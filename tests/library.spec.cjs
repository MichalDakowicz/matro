const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fixtures } = require('./fixtures.cjs');
const { createApp } = require('../packages/core/server');
const { dropdown } = require('./dropdown.cjs');

// Thirty-one films, so the A–Z rail has enough to appear.
const NAMES = ['Amber Road', ...Array.from({ length: 28 }, (_, n) => `Harbor ${String(n + 1).padStart(2, '0')}`), 'Meridian', 'Zephyr Line'];

test('library states: loading skeleton, load error, letter jump, search and removing a folder', async ({ browser }) => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'library-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  for (const name of NAMES) await fs.copyFile(f.mkv, path.join(media, `${name}.mkv`));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let context;
  try {
    await app.createUser('head', 'library-pass', 'admin');
    await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);

    let releaseLoad;
    const hold = new Promise(resolve => { releaseLoad = resolve; });
    let firstLoad = true;
    const failure = async route => {
      if (firstLoad) { firstLoad = false; await hold; }
      await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"The library is busy."}' });
    };
    await page.route('**/api/library', failure);
    await page.getByLabel('Username', { exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('library-pass');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    const skeleton = page.locator('.library-loading');
    await expect(skeleton).toBeVisible();
    await expect(skeleton).toHaveAttribute('role', 'status');
    await expect(skeleton).toHaveAttribute('aria-busy', 'true');
    await expect(skeleton.locator('.sr-only')).toHaveText('Loading your library');
    await expect(skeleton.locator('.grid .skeleton-card')).toHaveCount(12);
    await expect(skeleton.locator('.skeleton-poster')).toHaveCount(12);
    releaseLoad();
    await expect(page.getByRole('alert')).toHaveText('Connect to your Matro server to load the library.');
    await expect(page.locator('.dock')).toHaveCount(0);
    const retry = page.getByRole('button', { name: 'Try again', exact: true });
    await expect(retry).toBeFocused();
    await page.unroute('**/api/library', failure);
    await page.keyboard.press('Enter');

    await page.locator('.dock [data-tab="movie"]').click();
    const rail = page.getByRole('navigation', { name: 'Jump to a letter' });
    await expect(rail.getByRole('button')).toHaveText(['A', 'H', 'M', 'Z']);
    const last = page.getByRole('button', { name: 'Open Zephyr Line', exact: true });
    // The rail ignores scrolling until a frame after it is drawn, which a slow machine has not reached yet.
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    await page.locator('.shell').evaluate(shell => shell.scrollBy(0, 300)); // the rail only takes clicks while it is showing
    await expect(rail).toHaveClass(/shown/);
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
    await expect(page.locator('[data-search-unwatched], [data-search-field-clear], .search-recent')).toHaveCount(0);
    await search.fill('nothing like this');
    await expect(page.getByText('No matches.', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: /^Profile:/ }).click();
    await page.getByRole('button', { name: /^Folders/ }).click();
    const remove = page.getByRole('button', { name: 'Remove media from library' });
    await remove.click();
    const dialog = page.getByRole('dialog', { name: 'Remove folder from the library?' });
    await expect(dialog).toContainText('Files on disk will be kept.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator('.source-row')).toHaveCount(1);
    await remove.click();
    await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(page.locator('.source-row')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.locator('.dock [data-tab="movie"]').click();
    await expect(page.getByText('Add a folder on your server to fill this shelf.')).toBeVisible();
    await expect(fs.readdir(media)).resolves.toHaveLength(31);
  } finally {
    await context?.close();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

// The avatar is there before the library is: a click in that moment showed an account with nothing in it, or the page closed again by itself.
test('settings opened while the library loads show it once it is there, and stay open after a reload', async ({ browser }) => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'library-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  await fs.copyFile(f.mkv, path.join(media, 'Amber Road.mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let context;
  try {
    await app.createUser('head', 'library-pass', 'admin');
    await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    let release;
    await page.route('**/api/library', async route => { await new Promise(resolve => { release = resolve; }); await route.continue(); });
    const avatar = page.getByRole('button', { name: 'Profile: head' }), settings = page.getByRole('dialog', { name: 'Profile and settings' });
    const inLibrary = settings.locator('.web-stats div', { hasText: 'In the library' }).locator('strong');
    const openWhileLoading = async () => {
      await expect(page.locator('.library-loading')).toBeVisible();
      await avatar.click();
      release();
      await expect(inLibrary).toHaveText('1');
    };
    await page.getByLabel('Username', { exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('library-pass');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await openWhileLoading();
    await page.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);

    await page.locator('.dock [data-tab="movie"]').click();
    await avatar.click();
    await expect(settings).toBeVisible();
    await page.reload();
    await openWhileLoading();
    // Closing leads back to the page the reload was on.
    await page.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Movies', level: 1 })).toBeVisible();

    // Signing out must stay possible while the server does not answer.
    await page.reload();
    await expect(page.locator('.library-loading')).toBeVisible();
    await avatar.click();
    await expect(settings.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
    release();
  } finally {
    await context?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});
