const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fixtures } = require('./fixtures.cjs');
const { createApp } = require('../packages/core/server');
const { dropdown } = require('./dropdown.cjs');

// Thirty-one films, so the A–Z rail has enough to appear.
const NAMES = ['Amber Road', ...Array.from({ length: 28 }, (_, n) => `Harbor ${String(n + 1).padStart(2, '0')}`), 'Meridian', 'Zephyr Line'];

test('library states: loading skeleton, load error, letter jump, search and removing a folder', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'library-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  for (const name of NAMES) await fs.copyFile(f.mkv, path.join(media, `${name}.mkv`));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    await app.createUser('head', 'library-pass', 'admin');
    await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}` };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await browser.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].show(); });
    await page.setViewportSize({ width: 1280, height: 800 });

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
    await browser?.close();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('search takes the browse filters and focus, and the letter rail shows only while scrolling', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'search-filters-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  for (const name of [...NAMES, 'Lantern.S01E01']) await fs.copyFile(f.mkv, path.join(media, `${name}.mkv`));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    await app.createUser('head', 'search-pass', 'admin');
    await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}`, MATRO_METADATA: 'off' };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await browser.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].show(); });
    await page.setViewportSize({ width: 1280, height: 800 });
    // Genres and one long film, as TMDB metadata and a probe would give them.
    await page.route('**/api/library', async route => {
      const response = await route.fetch(), body = await response.json(), id = name => body.items.find(item => item.path.includes(name)).id;
      for (const name of ['Harbor 03', 'Harbor 04', 'Harbor 05']) body.metadata[id(name)] = { title: name, genres: ['Drama'] };
      body.metadata[id('Meridian')] = { title: 'Meridian', genres: ['Comedy'] };
      body.items.find(item => item.path.includes('Harbor 05')).duration = 7200;
      await route.fulfill({ response, json: body });
    });
    await page.getByLabel('Username', { exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('search-pass');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.locator('.dock')).toBeVisible();
    // One film is watched, one is half way through.
    await page.evaluate(async () => {
      const send = (method, url, body) => fetch(url, { method, headers: { 'content-type': 'application/json', 'x-matro': '1' }, body: JSON.stringify(body) });
      const { items } = await (await fetch('/api/library')).json(), id = name => items.find(item => item.path.includes(name)).id;
      const a = await send('PATCH', '/api/progress', { ids: [id('Harbor 01')], completed: true }), b = await send('PUT', '/api/state', { progress: { [id('Harbor 02')]: { position: 5, duration: 12 } } });
      if (!a.ok || !b.ok) throw new Error('could not seed progress');
    });
    await page.reload();

    // The letter rail lies bare along the edge, spread over the height, and shows only while the page scrolls.
    await page.locator('.dock [data-tab="movie"]').click();
    const rail = page.getByRole('navigation', { name: 'Jump to a letter' });
    await expect(rail.getByRole('button')).toHaveCount(4);
    await expect(rail).toHaveCSS('opacity', '0');
    await expect(rail).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(rail).toHaveCSS('backdrop-filter', 'none');
    const first = await rail.getByRole('button').first().boundingBox(), last = await rail.getByRole('button').last().boundingBox();
    expect(last.y + last.height - first.y).toBeLessThan(100); // packed tight
    expect((first.y + last.y + last.height) / 2).toBeGreaterThan(380); // and centred in the 800 px window
    expect((first.y + last.y + last.height) / 2).toBeLessThan(420);
    await page.locator('.shell').evaluate(shell => shell.scrollBy(0, 300));
    await expect(rail).toHaveClass(/shown/);
    await expect(rail).toHaveCSS('opacity', '1');
    // Pulled like a line: the letter under the pointer swells most, its neighbour less.
    const scaleOf = name => rail.getByRole('button', { name }).evaluate(el => new DOMMatrix(getComputedStyle(el).transform).a);
    await rail.getByRole('button', { name: 'Jump to H' }).hover();
    await expect.poll(() => scaleOf('Jump to H')).toBeGreaterThan(1.7);
    expect(await scaleOf('Jump to M')).toBeLessThan(await scaleOf('Jump to H'));
    await page.mouse.move(400, 400);
    await expect.poll(() => scaleOf('Jump to H')).toBeLessThan(1.3); // only the "here" swell is left
    await rail.hover();
    await page.waitForTimeout(2200);
    await expect(rail).toHaveClass(/shown/); // hovered, so it stays
    await page.mouse.move(400, 400);
    await expect(rail).not.toHaveClass(/shown/, { timeout: 4000 });
    await expect(rail).toHaveCSS('opacity', '0');
    await page.locator('.shell').evaluate(shell => shell.scrollTo(0, 0));
    await page.keyboard.press('Tab'); // keyboard access: focusing a letter shows the rail again
    await rail.getByRole('button', { name: 'Jump to A' }).focus();
    await expect(rail).toHaveCSS('opacity', '1');
    await rail.getByRole('button', { name: 'Jump to M' }).click(); // focus keeps it clickable while it is not shown
    await expect(page.getByRole('button', { name: 'Open Meridian', exact: true })).toBeInViewport();
    // A click jumps, marks that letter as the one you are at, lets the pull relax once the pointer leaves, and the rail fades out as usual.
    await expect(rail.locator('.here')).toHaveText('M');
    // Aim at H's own slot: a swollen M overlaps it, as a real pointer would find too.
    const [x, y] = await rail.getByRole('button', { name: 'Jump to H' }).evaluate(el => { const box = el.parentElement.getBoundingClientRect(); return [box.right - 11, box.top + el.offsetTop + el.offsetHeight / 2]; });
    await page.mouse.move(x, y);
    await page.mouse.down(); await page.mouse.up();
    await expect(page.getByRole('button', { name: 'Open Harbor 01', exact: true })).toBeInViewport();
    await expect(rail.locator('.here')).toHaveText('H');
    await page.mouse.move(400, 400);
    await expect.poll(() => rail.getByRole('button').evaluateAll(all => Math.max(...all.filter(b => !b.classList.contains('here')).map(b => new DOMMatrix(getComputedStyle(b).transform).a)))).toBeLessThan(1.05);
    await expect(rail).not.toHaveClass(/shown/, { timeout: 4000 });
    await expect(rail).toHaveCSS('opacity', '0');

    // Entering Search puts the caret in the field: tab click, Ctrl+K and history.
    await page.locator('.dock [data-tab="search"]').click();
    const field = page.getByRole('searchbox', { name: 'Search library' });
    await expect(field).toBeFocused();
    await page.locator('.dock [data-tab="movie"]').click();
    await expect(page.locator('.dock [data-tab="movie"]')).toHaveAttribute('aria-current', 'page'); // the tab slides in first
    await page.keyboard.press('Control+k');
    await expect(field).toBeFocused();
    await page.locator('.dock [data-tab="show"]').click();
    await expect(page.locator('.dock [data-tab="show"]')).toHaveAttribute('aria-current', 'page');
    await page.goBack();
    await expect(field).toBeFocused();
    await page.goForward();
    await expect(field).toHaveCount(0);
    await page.goBack();
    await expect(field).toBeFocused();

    // The same filters as the Movies page, one row under the field; no stray Unwatched control.
    const cards = page.locator('.page .grid .card'), status = page.getByRole('group', { name: 'Filter by status' });
    await expect(page.locator('[data-search-unwatched]')).toHaveCount(0);
    await expect(status.getByRole('button')).toHaveText(['All', 'Unwatched', 'In progress', 'Watched']);
    await expect(dropdown(page.locator('select[data-browse-option="kind"]')).trigger).toBeVisible();
    await expect(dropdown(page.locator('select[data-browse-option="sort"]')).trigger).toBeVisible();
    await expect(cards).toHaveCount(32);
    await status.getByRole('button', { name: 'Watched', exact: true }).click();
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText('Harbor 01');
    await status.getByRole('button', { name: 'In progress' }).click();
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText('Harbor 02');
    await status.getByRole('button', { name: 'Unwatched', exact: true }).click();
    await expect(cards).toHaveCount(30);
    await field.fill('harbor 0');
    await expect(field).toBeFocused();
    await expect(cards).toHaveCount(7); // Harbor 03 to 09; 01 and 02 are not unwatched
    await status.getByRole('button', { name: 'All', exact: true }).click();
    await expect(cards).toHaveCount(9);
    await dropdown(page.locator('select[data-browse-option="kind"]')).pickValue('show');
    await expect(page.getByText('No matches.', { exact: true })).toBeVisible();
    await field.fill('');
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText('Lantern');
    await dropdown(page.locator('select[data-browse-option="sort"]')).pickValue('added');
    await expect(page.locator('select[data-browse-option="sort"]')).toHaveValue('added');

    // The chosen genre survives typing, Under 40 minutes applies, files follow both, and Back restores the filtered view.
    const genre = dropdown(page.locator('select[data-browse-option="genre"]')), rows = page.locator('.file-row');
    await dropdown(page.locator('select[data-browse-option="kind"]')).pickValue('movie');
    await expect(cards).toHaveCount(31);
    await genre.pickValue('Drama');
    await expect(cards).toHaveCount(3);
    await field.fill('harbor');
    await expect(genre.select).toHaveValue('Drama');
    await expect(cards).toHaveCount(3);
    await expect(rows).toHaveCount(3);
    await page.getByLabel('Under 40 minutes').check();
    await expect(cards).toHaveCount(2);
    await expect(rows).toHaveCount(2);
    await page.locator('.dock [data-tab="movie"]').click();
    await expect(page.locator('.dock [data-tab="movie"]')).toHaveAttribute('aria-current', 'page');
    await page.goBack();
    await expect(genre.select).toHaveValue('Drama');
    await expect(page.getByLabel('Under 40 minutes')).toBeChecked();
    await expect(cards).toHaveCount(2);
    await status.getByRole('button', { name: 'Watched', exact: true }).click();
    await expect(status.getByRole('button', { name: 'Watched', exact: true })).toBeFocused(); // a chip keeps focus after the redraw

    // Ctrl+K leaves an open dialog alone.
    await page.evaluate(() => { const dialog = document.createElement('dialog'); dialog.innerHTML = '<input id="probe" aria-label="Probe">'; document.body.append(dialog); dialog.showModal(); });
    await expect(page.locator('#probe')).toBeFocused();
    await page.keyboard.press('Control+k');
    await expect(page.locator('#probe')).toBeFocused();
  } finally {
    await browser?.close();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});
