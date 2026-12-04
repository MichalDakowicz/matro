const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fixtures } = require('./fixtures.cjs');
const { createApp } = require('../packages/core/server');

// Thirty-one films, so the A–Z rail has enough to appear.
const NAMES = ['Amber Road', ...Array.from({ length: 28 }, (_, n) => `Harbor ${String(n + 1).padStart(2, '0')}`), 'Meridian', 'Zephyr Line'];

test('library states: load error, recent searches, letter jump, a list page and removing a folder', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'library-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  for (const name of NAMES) await fs.copyFile(f.mkv, path.join(media, `${name}.mkv`));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    const user = await app.createUser('head', 'library-pass', 'admin');
    await library.addFolder(media);
    const id = db.prepare('SELECT id FROM items WHERE path LIKE ?').get('%Meridian%').id;
    app.titleLists.update(user, { action: 'set', listId: 'watch-later', titleId: id, present: true });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}` };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await browser.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].show(); });
    await page.setViewportSize({ width: 1280, height: 800 });

    const failure = route => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"The library is busy."}' });
    await page.route('**/api/library', failure);
    await page.getByLabel('Username', { exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('library-pass');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveText('Connect to your Matro server to load the library.');
    await expect(page.locator('.dock')).toHaveCount(0);
    const retry = page.getByRole('button', { name: 'Try again', exact: true });
    await expect(retry).toBeFocused();
    await page.unroute('**/api/library', failure);
    await page.keyboard.press('Enter');

    // The shelf's See all opens the list; Escape and the browser's Back both leave it.
    const seeAll = page.getByRole('button', { name: 'See all 1 title', exact: true });
    await seeAll.click();
    await expect(page.getByRole('heading', { name: 'Watch Later', level: 1 })).toBeFocused();
    await expect(page.locator('.page-sub')).toHaveText('1 title');
    await page.keyboard.press('Escape');
    await expect(seeAll).toBeFocused();
    await seeAll.click();
    await expect(page.locator('.list-page')).toBeVisible();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.goBack();
    await expect(page.locator('.list-page')).toHaveCount(0);

    await page.locator('.dock [data-tab="movie"]').click();
    const rail = page.getByRole('navigation', { name: 'Jump to a letter' });
    await expect(rail.getByRole('button')).toHaveText(['A', 'H', 'M', 'Z']);
    const last = page.getByRole('button', { name: 'Open Zephyr Line', exact: true });
    await rail.getByRole('button', { name: 'Jump to M' }).click();
    await expect(page.getByRole('button', { name: 'Open Meridian', exact: true })).toBeInViewport();
    await rail.getByRole('button', { name: 'Jump to A' }).focus();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport();
    await page.keyboard.press('a');
    await expect(page.getByRole('button', { name: 'Open Amber Road', exact: true })).toBeFocused();
    await page.getByRole('button', { name: 'Refresh library', exact: true }).first().click();
    await expect(page.locator('#toast')).toHaveText('Library is up to date.');
    // A refresh that fails keeps the catalog and offers Try again; it never swaps in the offline library.
    await page.route('**/api/library', failure);
    await page.getByRole('button', { name: 'Refresh library', exact: true }).first().click();
    await expect(page.locator('#toast').getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open Zephyr Line', exact: true })).toHaveCount(1);
    await page.unroute('**/api/library', failure);
    await page.locator('#toast').getByRole('button', { name: 'Try again' }).click();
    await expect(page.locator('#toast')).toHaveText('Library is up to date.');

    await page.keyboard.press('Control+k');
    const search = page.getByRole('searchbox', { name: 'Search library' });
    await search.fill('meridian');
    await expect(search).toBeFocused();
    await expect(page.locator('.search-summary')).toHaveText('2 results across 31 files');
    await search.press('Enter');
    await search.fill('nothing like this');
    await expect(page.getByText('Nothing in your library matches. Check the spelling, or try part of a title or file name.')).toBeVisible();
    await page.reload();
    await page.locator('.dock [data-tab="search"]').click();
    await page.getByRole('button', { name: 'Search for meridian' }).click();
    await expect(search).toHaveValue('meridian');
    await search.fill('');
    const unwatched = page.getByRole('button', { name: 'Unwatched', exact: true });
    await unwatched.click();
    await expect(unwatched).toBeFocused();
    await expect(page.getByRole('heading', { name: 'Recent' })).toHaveCount(0);
    await unwatched.click();
    await page.getByRole('button', { name: 'Clear recent searches' }).click();
    await expect(page.getByRole('heading', { name: 'Recent' })).toHaveCount(0);

    await page.locator('.dock [data-tab="folders"]').click();
    const remove = page.getByRole('button', { name: 'Remove media from library' });
    await remove.click();
    const dialog = page.getByRole('dialog', { name: 'Remove folder from the library?' });
    await expect(dialog).toContainText('Files on disk will be kept.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator('.source-row')).toHaveCount(1);
    await remove.click();
    await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(page.locator('.source-row')).toHaveCount(0);
    await page.locator('.dock [data-tab="movie"]').click();
    await expect(page.getByText('Add a folder on your server to fill this shelf.')).toBeVisible();
    await expect(fs.readdir(media)).resolves.toHaveLength(31);
  } finally {
    await browser?.close();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});
