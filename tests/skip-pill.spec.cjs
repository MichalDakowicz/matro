const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fixtures, dir } = require('./fixtures.cjs');
const { createApp } = require('../packages/core/server');

// The Skip pill shows whenever playback is inside a skip range and is gone outside one: subtitles off, controls
// shown or auto-hidden, cursor idle.
test('skip pill shows inside a segment with subtitles off and the controls auto-hidden, and not outside one', async ({ browser }) => {
  const { mkv } = await fixtures(), root = await fs.mkdtemp(path.join(dir, 'skip-pill-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  await fs.copyFile(mkv, path.join(media, 'Babel Archive (2021).mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} }, watchLibrary: false });
  const shot = path.resolve(__dirname, '..', 'test-results', 'skip-idle-no-subtitles.png'); await fs.mkdir(path.dirname(shot), { recursive: true });
  let context;
  try {
    await app.createUser('head', 'fixture-skip', 'admin');
    await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`, headers = { 'content-type': 'application/json', 'x-matro': '1', origin: base };
    const login = await fetch(`${base}/api/login`, { method: 'POST', headers, body: JSON.stringify({ username: 'head', password: 'fixture-skip' }) });
    const cookie = login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    const put = (url, body) => fetch(`${base}${url}`, { method: url.includes('state') ? 'PUT' : 'POST', headers: { ...headers, cookie }, body: JSON.stringify(body) }).then(r => expect(r.ok).toBe(true));
    await put('/api/state', { preferences: { trackDefaults: { subtitles: 'off' } } });
    await put('/api/segments/manual', { changes: [{ id: db.prepare('SELECT id FROM items').get().id, markers: [{ type: 'intro', start: 5, end: 11 }] }] });
    context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(base);
    await page.getByLabel('Username', { exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('fixture-skip');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Open Babel Archive', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    const stage = page.locator('.stage'), skip = page.getByRole('button', { name: 'Skip intro', exact: true }), position = () => page.locator('#seek').evaluate(el => Number(el.value));
    await expect.poll(position).toBeGreaterThan(.1);
    await expect(page.locator('#subtitle-caption')).toHaveText('');
    // Playing from the start: let the controls auto-hide (3.2 s) before entering the intro (5 s to 11 s).
    await page.evaluate(() => document.activeElement?.blur());
    await page.mouse.move(640, 300);
    await expect(stage).toHaveClass(/idle/, { timeout: 6000 });
    expect(await position()).toBeLessThan(5);
    await expect(skip).toBeHidden();
    await expect.poll(position, { timeout: 6000 }).toBeGreaterThan(5.2);
    await expect(stage).toHaveClass(/idle/);
    await expect(page.locator('.player-controls')).toHaveCSS('opacity', '0.001');
    // At exactly 0 the hidden heading makes Electron on Windows drop captions in a wide film's black bar; screenshots don't show it.
    await expect(page.locator('.player-top')).toHaveCSS('opacity', '0.001');
    await expect(skip).toBeVisible();
    await page.screenshot({ path: shot });
    await skip.click();
    await expect.poll(position).toBeGreaterThanOrEqual(11);
    await expect(skip).toBeHidden();
    await expect(page.locator('#skip-segment')).toBeHidden();
  } finally {
    await context?.close();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});
