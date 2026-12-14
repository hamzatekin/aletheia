import { expect, test, type Page } from '@playwright/test';
import { edit, focused, gotoHome, onTallHiddenNote, reloadApp, row } from './helpers';

// An item and its note read as one block (Bear, Logseq): no box around the
// note, the arrows go through it, and an item with no name takes its note's
// first line.

/** Two items at the top of Home: Alpha with a two-paragraph note, then Beta. */
async function alphaBeta(page: Page): Promise<void> {
  await page.evaluate(() => {
    const { engine } = (window as any).__aletheia;
    engine.execute({ type: 'createNode', id: 'beta', parentId: null, at: 'first', content: 'Beta' });
    engine.execute({ type: 'createNode', id: 'alpha', parentId: null, at: 'first', content: 'Alpha', note: 'one\n\ntwo' });
  });
}

const alpha = (page: Page) => row(page, 'Alpha');
const note = (page: Page, id: string) => page.evaluate((id) => (window as any).__aletheia.engine.tree.get(id).note, id);

test('a note sits under its item with no box, at the same left edge', async ({ page }) => {
  await gotoHome(page);
  await alphaBeta(page);
  const alpha = row(page, 'Alpha');
  const card = alpha.locator('.note-card');
  expect(await card.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
  expect(await card.evaluate((el) => getComputedStyle(el).paddingLeft)).toBe('0px');
  const content = (await alpha.locator('.node-content').boundingBox())!;
  const text = (await alpha.locator('.node-note p').first().boundingBox())!;
  expect(Math.abs(text.x - content.x)).toBeLessThanOrEqual(1);
  expect(text.y - (content.y + content.height)).toBeLessThanOrEqual(3);
});

test('↓ goes from an item into its note, and ↑ from the next item back into it', async ({ page }) => {
  await gotoHome(page);
  await alphaBeta(page);
  await edit(page, 'Alpha');
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => focused(page)).toBe('Alpha:note');
  await page.keyboard.type('X');
  await expect.poll(() => note(page, 'alpha')).toBe('Xone\n\ntwo');
  // Down again to the note's last line, then out of it to the next item.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => focused(page)).toBe('Beta:content');
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => focused(page)).toBe('Alpha:note');
  await page.keyboard.type('Y');
  await page.keyboard.press('Escape');
  await expect.poll(() => focused(page)).toBe('Alpha:content');
  expect(await note(page, 'alpha')).toBe('Xone\n\ntwoY');

  // A collapsed note: ↑ from the next item skips it, as it is hidden; ↓ from
  // its own item still goes in, since the item you're on shows its note.
  await page.keyboard.press('Escape');
  await alpha(page).hover();
  await alpha(page).getByTestId('note-toggle').click();
  await expect(alpha(page).locator('.node-note')).toHaveCount(0);
  await edit(page, 'Beta');
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => focused(page)).toBe('Alpha:content');
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => focused(page)).toBe('Alpha:note');
});

test('a note is hidden in the list, with a mark, and shows only while you are on its item', async ({ page }) => {
  await gotoHome(page, { collapsedNotes: true });
  await alphaBeta(page);
  const viewNote = alpha(page).locator('.node-note');
  const marker = alpha(page).getByTestId('note-marker');
  await expect(viewNote).toHaveCount(0);
  await expect(marker).toBeVisible();
  // The mark sits right after the item's text, on its line, as in Dynalist.
  const text = (await alpha(page).locator('.node-content > span').boundingBox())!;
  const mark = (await marker.boundingBox())!;
  expect(Math.round(mark.x - (text.x + text.width))).toBe(8);
  expect(Math.abs(mark.y + mark.height / 2 - (text.y + text.height / 2))).toBeLessThan(3);
  await expect(page.locator('[data-node-id="beta"] [data-testid=note-marker]')).toHaveCount(0);
  // On the item: the whole note slides open under its text, and the mark goes.
  await edit(page, 'Alpha');
  await expect(viewNote.locator('p')).toHaveText(['one', 'two']);
  await expect(marker).toHaveCount(0);
  expect(await alpha(page).locator('.note-card').evaluate((el) => getComputedStyle(el).animationName)).toBe('note-slide');
  // Editing the note and leaving hides it again: it doesn't stay open.
  await page.keyboard.press('Shift+Enter');
  await expect.poll(() => focused(page)).toBe('Alpha:note');
  await page.keyboard.type('!');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect.poll(() => focused(page)).toBeNull();
  await expect(viewNote).toHaveCount(0);
  await expect(marker).toBeVisible();
  expect(await note(page, 'alpha')).toBe('!one\n\ntwo');
});

test('clicking between an item and its hidden note keeps the item highlighted and the note open, with the caret where you clicked', async ({ page }) => {
  await gotoHome(page, { collapsedNotes: true });
  await alphaBeta(page);
  await edit(page, 'Alpha');
  await expect(alpha(page).locator('.node-note p')).toHaveText(['one', 'two']);
  // Count every change to the row that leaves it without its note, or without its highlight.
  await alpha(page).evaluate((el) => {
    (window as any).noteGone = 0;
    (window as any).unhighlighted = 0;
    new MutationObserver(() => {
      if (!el.querySelector('.note-card')) (window as any).noteGone++;
      if (!el.matches('.row-focused') && !el.querySelector('.row-focused')) (window as any).unhighlighted++;
    }).observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  });
  const noteGone = () => page.evaluate(() => (window as any).noteGone);
  const unhighlighted = () => page.evaluate(() => (window as any).unhighlighted);
  // To the right of the note's last line: the caret goes to its end.
  await alpha(page).locator('.node-note p').nth(1).click();
  await expect.poll(() => focused(page)).toBe('Alpha:note');
  await page.keyboard.type('!');
  await expect.poll(() => note(page, 'alpha')).toBe('one\n\ntwo!');
  // And back up into the item's text.
  await alpha(page).locator('.node-content').click();
  await expect.poll(() => focused(page)).toBe('Alpha:content');
  expect(await noteGone()).toBe(0);
  expect(await unhighlighted()).toBe(0);
  // A note that is always shown doesn't slide when you get on its item.
  await alpha(page).getByTestId('note-toggle').click();
  await page.evaluate(() => (window as any).__aletheia.engine.flush());
  await reloadApp(page);
  await edit(page, 'Alpha');
  expect(await alpha(page).locator('.note-card').evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
});

test('pressing an item under the open hidden note you leave: nothing moves while you press, and the item stays put as the note slides shut', async ({ page }) => {
  await gotoHome(page, { collapsedNotes: true });
  const before = await onTallHiddenNote(page, 40);
  const beta = row(page, 'Beta');
  const top = () => beta.evaluate((el) => el.getBoundingClientRect().top);
  const box = (await beta.locator('.node-content').boundingBox())!;
  await page.mouse.move(box.x + 5, box.y + box.height / 2);
  await page.mouse.down();
  // The note waits for the press to end: it hasn't started closing, and Beta is still under the pointer.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  expect(await alpha(page).locator('.note-card').evaluate((el) => el.getAnimations().length)).toBe(0);
  expect(await top()).toBe(before);
  await page.mouse.up();
  await expect.poll(() => focused(page)).toBe('Beta:content');
  await expect(alpha(page).getByTestId('note-marker')).toBeVisible();
  await expect(alpha(page).locator('.note-card')).toHaveCount(0);
  // The page scrolled up by the note's height instead of Beta moving.
  expect(await top()).toBe(before);
});

test('near the top, where the page can\'t scroll up far enough, the note you leave slides shut and the item you clicked glides up to it', async ({ page }) => {
  await gotoHome(page, { collapsedNotes: true });
  await onTallHiddenNote(page, 0);
  // Slowed down, so the slide is still under way when the test looks at it.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.1 });
  await row(page, 'Beta').locator('.node-content').click();
  await expect.poll(() => focused(page)).toBe('Beta:content');
  expect(await alpha(page).locator('.note-card').evaluate((el) => el.getAnimations().map((a) => (a.effect as KeyframeEffect).getKeyframes().map((k) => k.height)))).toEqual([[expect.stringMatching(/^\d+(\.\d+)?px$/), '0px']]);
  await expect(alpha(page).locator('.note-card')).toHaveCount(0, { timeout: 5000 });
  const [alphaBottom, betaTop, scrollY] = await page.evaluate(() => [
    document.querySelector('[data-node-id="alpha"]')!.getBoundingClientRect().bottom,
    document.querySelector('[data-node-id="beta"]')!.getBoundingClientRect().top,
    window.scrollY,
  ]);
  expect(betaTop).toBe(alphaBottom);
  expect(scrollY).toBe(0);
});

test('an item with no name takes its note\'s first line when the caret leaves it', async ({ page }) => {
  await gotoHome(page);
  await alphaBeta(page);
  await edit(page, 'Alpha');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Shift+Enter');
  await expect.poll(() => focused(page)).toBe(':note');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => {
    const n = (window as any).__aletheia.engine.tree.get('alpha');
    return [n.content, n.note];
  })).toEqual(['one', 'two']);
  await expect(row(page, 'one').locator('.node-content')).toHaveText('one');
});

