const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fixtures } = require('./fixtures.cjs');
const { dropdown } = require('./dropdown.cjs');
const { createApp } = require('../packages/core/server');

test('a title with two editions asks which to play, remembers it, switches from the title page and keeps extended episodes beside the standard ones', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'web-editions-'));
  const films = path.join(root, 'media', 'Heat (1995)'), show = path.join(root, 'media', 'Editweb', 'Season 1');
  await fs.mkdir(films, { recursive: true }); await fs.mkdir(show, { recursive: true });
  for (const name of ['Heat (1995).mkv', "Heat (1995) {edition-Director's Cut}.mkv"]) await fs.copyFile(f.mkv, path.join(films, name));
  for (const name of ['Editweb.S01E01.One.mkv', 'Editweb.S01E01.One.Extended.mkv', 'Editweb.S01E02.Two.mkv']) await fs.copyFile(f.mkv, path.join(show, name));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    const user = await app.createUser('head', 'editions-test-password', 'admin');
    await library.addFolder(path.join(root, 'media'));
    const idOf = name => db.prepare('SELECT id FROM active_items WHERE path LIKE ?').get('%' + name).id;
    const standard = idOf('Heat (1995).mkv'), cut = idOf("{edition-Director's Cut}.mkv"), extended = idOf('One.Extended.mkv'), regular = idOf('One.mkv');
    const preferences = () => JSON.parse(db.prepare('SELECT data FROM user_state WHERE user_id = ?').get(user)?.data || '{}').preferences?.editions || {};
    const group = db.prepare('SELECT edition_group FROM active_items WHERE id = ?').get(cut).edition_group;
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}`, MATRO_METADATA: 'off' }; delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow(), streamed = [];
    page.on('request', request => { const match = request.url().match(/\/api\/items\/([0-9a-f]+)\/(?:direct|transcode)/); if (match) streamed.push(match[1]); });
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('editions-test-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();

    // Play asks first, with each edition's name and details.
    await page.getByRole('button', { name: 'Open Heat', exact: true }).click();
    const play = page.locator('#detail-overlay .split-main'), ask = page.getByRole('dialog', { name: 'Which edition?' });
    // Pressing Play over and over opens one dialog, and Esc gives focus back to the button.
    await play.focus();
    await play.evaluate(button => { button.click(); button.click(); button.click(); });
    await expect(ask).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(ask).toHaveCount(0);
    await expect(play).toBeFocused();
    await play.click();
    await expect(ask.locator('.edition-row')).toHaveText([/Standard/, /Director's Cut/]);
    await ask.getByRole('button', { name: /Director's Cut/ }).click();
    await expect.poll(() => streamed.includes(cut)).toBe(true);
    await expect.poll(preferences).toEqual({ [group]: cut });

    // The choice is the default: the same Play no longer asks, and the quiet Edition control shows it.
    // A reload on the player lands on the title page.
    await page.reload();
    await expect(page.locator('#detail-overlay')).toBeVisible();
    const edition = dropdown(page.locator('select[data-edition-pick]'));
    await expect(edition.trigger).toContainText("Director's Cut");
    await edition.pickValue(standard);
    await expect.poll(preferences).toEqual({ [group]: standard });
    await expect(edition.trigger).toContainText('Standard');
    expect(streamed.filter(id => id === standard)).toHaveLength(0);
    streamed.length = 0;
    await page.locator('#detail-overlay .split-main').click();
    await expect.poll(() => streamed.includes(standard)).toBe(true);
    await expect(ask).toHaveCount(0);

    // A reload on the player lands on its title page, so start the next steps from Home.
    const home = async () => { await page.evaluate(() => history.replaceState(null, '', '/')); await page.reload(); };
    // An extended episode sits beside the regular one instead of replacing or doubling it.
    await home();
    await page.getByRole('button', { name: 'Open Editweb', exact: true }).click();
    await expect(page.locator('.episode-entry')).toHaveCount(2);
    await expect(page.locator('#editions-title')).toHaveCount(0);
    const pick = dropdown(page.locator('.episode-entry select[data-edition-pick]'));
    await expect(pick.trigger).toContainText('2 editions');
    streamed.length = 0;
    await page.locator(`.episode-entry [data-play="${regular}"]`).click();
    await expect(ask.locator('.edition-row')).toHaveText([/Standard/, /Extended/]);
    await ask.getByRole('button', { name: /Extended/ }).click();
    await expect.poll(() => streamed.includes(extended)).toBe(true);
    await home();
    await page.getByRole('button', { name: 'Open Editweb', exact: true }).click();
    await expect(page.locator('.episode-entry')).toHaveCount(2);
    await expect(page.locator(`.episode-entry [data-play="${extended}"]`)).toBeVisible();
    await expect(page.locator(`.episode-entry [data-play="${regular}"]`)).toHaveCount(0);

    // A file result plays that exact file and leaves the remembered edition alone.
    await page.reload();
    streamed.length = 0;
    await page.locator('.dock [data-tab="search"]').click();
    await page.getByRole('searchbox', { name: 'Search library' }).fill('Heat');
    await page.locator('.file-row', { hasText: 'Director' }).click();
    await expect.poll(() => streamed.includes(cut)).toBe(true);
    expect((await preferences())[group]).toBe(standard);

    // A write the server rejects puts the last accepted choice back.
    await home();
    await page.getByRole('button', { name: 'Open Heat', exact: true }).click();
    await page.route('**/api/state', route => route.request().method() === 'PUT' ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"test: write failed"}' }) : route.continue());
    await edition.pickValue(cut);
    await expect(page.getByText('test: write failed')).toBeVisible();
    await expect(edition.trigger).toContainText('Standard');
    expect((await preferences())[group]).toBe(standard);
    await page.unroute('**/api/state');

    // Resume plays the file whose checkpoint it shows, not the remembered edition (standard film, extended episode):
    // on a show's title page and in the featured reel.
    await page.evaluate(async ids => {
      const progress = Object.fromEntries(ids.map(id => [id, { position: 6, duration: 12, completed: false, updated: Date.now() }]));
      await fetch('/api/state', { method: 'PUT', headers: { 'x-matro': '1', 'content-type': 'application/json' }, body: JSON.stringify({ progress }) });
    }, [cut, regular]);
    for (const where of ['title', 'reel']) {
      await home();
      if (where === 'title') await page.getByRole('button', { name: 'Open Editweb', exact: true }).click();
      const resume = where === 'title' ? page.locator('#detail-overlay .detail-actions .pill.primary') : page.locator('#show-meta [data-play]');
      if (where === 'reel') await expect(resume).toHaveText(/Resume watching/);
      await expect(resume).toHaveAttribute('data-exact', '');
      const shown = await resume.getAttribute('data-play');
      expect(where === 'title' ? [regular] : [regular, cut]).toContain(shown);
      streamed.length = 0;
      await resume.click();
      await expect.poll(() => streamed.includes(shown)).toBe(true);
      expect(streamed).not.toContain(shown === cut ? standard : extended);
    }

    // A long edition name truncates instead of pushing the chevron off a narrow screen, and both halves keep one height.
    await home();
    await page.getByRole('button', { name: 'Open Heat', exact: true }).click();
    await page.locator('#detail-overlay .split-label').evaluate(label => { label.textContent = 'Play · The Extended Anniversary Restoration Edition With Commentary'; });
    for (const width of [375, 320]) {
      await page.setViewportSize({ width: width, height: 800 });
      const main = await page.locator('#detail-overlay .split-main').boundingBox(), chevron = await page.locator('#detail-overlay .edition-split .dd-trigger').boundingBox();
      expect(chevron.x + chevron.width).toBeLessThanOrEqual(width);
      expect(Math.abs(chevron.height - main.height)).toBeLessThanOrEqual(1);
      await expect(page.locator('#detail-overlay .split-main')).toHaveAccessibleName(/With Commentary/);
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    // Removing a show's saved copies reaches every edition of its episodes.
    await home();
    await page.getByRole('button', { name: 'Open Editweb', exact: true }).click();
    const removal = (await page.locator('#detail-overlay [data-offline-remove]').getAttribute('data-offline-remove')).split(',');
    expect(removal).toContain(regular);
    expect(removal).toContain(extended);
  } finally {
    await browser?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    // Windows can hold the profile and media files for a moment after Electron and the server close.
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});

test('a show sub-season like DC can be renamed and attached onto standard episodes as playable editions', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'web-attach-editions-'));
  const show = path.join(root, 'media', 'Shows', 'Neon Genesis Evangelion');
  const s01 = path.join(show, 'S01'), dc = path.join(show, 'DC');
  await fs.mkdir(s01, { recursive: true }); await fs.mkdir(dc, { recursive: true });
  for (const n of [21, 22]) {
    await fs.copyFile(f.mkv, path.join(s01, `S01E${n} Neon Genesis Evangelion (1995) [720p].mkv`));
    await fs.copyFile(f.mkv, path.join(dc, `DC ${n} Neon Genesis Evangelion (1995) [720p].mkv`));
  }
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    await app.createUser('head', 'attach-test-password', 'admin');
    await library.addFolder(path.join(root, 'media'));
    const dc21Old = db.prepare("SELECT id FROM active_items WHERE path LIKE '%DC 21%'").get().id;
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}`, MATRO_METADATA: 'off' }; delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow(), streamed = [];
    page.on('request', request => { const match = request.url().match(/\/api\/items\/([0-9a-f]+)\/(?:direct|transcode)/); if (match) streamed.push(match[1]); });
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('attach-test-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Open Neon Genesis Evangelion', exact: true })).toBeVisible();

    // Seed watch progress on DC 21 before attaching.
    await page.evaluate(async id => {
      const res = await fetch('/api/state', { method: 'PUT', headers: { 'x-matro': '1', 'content-type': 'application/json' },
        body: JSON.stringify({ progress: { [id]: { position: 6, duration: 12, completed: false, updated: Date.now() } } }) });
      if (!res.ok) throw new Error(`PUT /api/state failed: ${res.status}`);
    }, dc21Old);
    await page.reload();

    await page.getByRole('button', { name: 'Open Neon Genesis Evangelion', exact: true }).click();
    const tabs = page.getByRole('tablist', { name: 'Seasons' }).getByRole('tab');
    await expect(tabs).toHaveText(['Season 10/2', 'DC0/2']);
    await tabs.nth(1).click();
    const dcPanel = page.locator('[data-season-panel="DC"]');
    const attachTrigger = dcPanel.getByRole('button', { name: 'Attach as editions…' });
    await attachTrigger.focus();
    await page.keyboard.press('Enter');

    const dialog = page.getByRole('dialog', { name: 'Attach DC as editions' });
    await expect(dialog).toBeVisible();
    // Esc closes the dialog and returns focus to the trigger button.
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(attachTrigger).toBeFocused();
    await attachTrigger.press('Enter');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('input[name="label"]')).toHaveValue("Director's Cut");
    await expect(dialog.locator('[data-attach-preview="0"]')).toContainText("→ S01/S01E21 Neon Genesis Evangelion (1995) {edition-Director's Cut} [720p].mkv");
    await expect(dialog.locator('[data-attach-preview="1"]')).toContainText("→ S01/S01E22 Neon Genesis Evangelion (1995) {edition-Director's Cut} [720p].mkv");

    // Check both themes and narrow width layout stay within the viewport.
    await page.evaluate(() => window.matroTheme?.set?.('light'));
    await page.setViewportSize({ width: 375, height: 800 });
    const box = await dialog.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(375);
    await page.evaluate(() => window.matroTheme?.set?.('dark'));
    await page.setViewportSize({ width: 1280, height: 800 });

    // A server failure keeps the dialog open and shows the error inline.
    await page.route('**/attach-editions', route => route.fulfill({ status: 409, contentType: 'application/json', body: '{"error":"test: conflict"}' }));
    await dialog.getByRole('button', { name: 'Rename & attach' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('test: conflict');
    await expect(dialog).toBeVisible();
    await page.unroute('**/attach-editions');

    await dialog.getByRole('button', { name: 'Rename & attach' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText("Attached 2 editions as Director's Cut.")).toBeVisible();

    // DC tab is gone immediately; Season 1 now has both episodes with edition pickers and preserved progress on E21, surviving reload.
    await expect(page.getByRole('tablist', { name: 'Seasons' })).toHaveCount(0);
    await expect(page.locator('.episode-entry')).toHaveCount(2);
    await page.reload();
    await page.getByRole('button', { name: 'Open Neon Genesis Evangelion', exact: true }).click();
    await expect(page.getByRole('tablist', { name: 'Seasons' })).toHaveCount(0);
    const entries = page.locator('.episode-entry');
    await expect(entries).toHaveCount(2);
    await expect(entries.nth(0)).toContainText('S1 E21');
    await expect(entries.nth(0)).toContainText("Director's Cut · 720p");
    await expect(entries.nth(0)).toContainText('0:06 watched');

    // Episode 22 has no chosen edition yet, so clicking it asks with standard first and Director's Cut second.
    await entries.nth(1).locator('[data-play]').click();
    const ask = page.getByRole('dialog', { name: 'Which edition?' });
    await expect(ask.locator('.edition-row')).toHaveText([/^720p/, /^Director's Cut · 720p/]);
    await ask.getByRole('button', { name: /Director's Cut/ }).click();
    const newDc22 = db.prepare("SELECT id FROM active_items WHERE path LIKE '%S01E22%{edition-Director''s Cut}%'").get().id;
    await expect.poll(() => streamed.includes(newDc22)).toBe(true);
  } finally {
    await browser?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});
