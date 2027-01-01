const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fixtures } = require('./fixtures.cjs');
const { dropdown } = require('./dropdown.cjs');
const { createApp } = require('../packages/core/server');
const { ffmpeg, run } = require('../packages/core/desktop/media.cjs');

// Signing out asks first.
async function signOut(page) {
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByRole('dialog', { name: 'Sign out?' }).getByRole('button', { name: 'Sign out', exact: true }).click();
}

test('the invite QR carries the fragment link and both link forms open the join form', async ({ browser }) => {
  const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'matro-invite-ui-'));
  const { app, server, db } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} }, movieRequests: { env: {} } });
  let context;
  try {
    await app.createUser('head', 'invite-ui-password', 'admin');
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(base);
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('invite-ui-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Profile: head' }).click();
    await page.getByRole('button', { name: /^People and invites/ }).click();
    await page.getByRole('button', { name: 'Create invite code' }).click();
    const dialog = page.getByRole('dialog', { name: 'Invite code' });
    const code = (await dialog.locator('.web-code').textContent()).trim();
    await expect(dialog.locator('.qr-block')).toHaveAttribute('data-link', `${base}/#/join/${code}`);
    // In a browser of their own, as an invited person opens it. A page that was signed out reloads itself, which cuts into the test's own navigation.
    for (const url of [`${base}/#/join/${code}`, `${base}/?invite=${code}`]) {
      const guest = await browser.newContext({ serviceWorkers: 'block' });
      try {
        const invited = await guest.newPage();
        await invited.goto(url);
        await expect(invited.getByLabel('Invite code')).toHaveValue(code);
      } finally { await guest.close(); }
    }
  } finally {
    await context?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('a failed browser logout survives reload and a replacement account gets a fresh recovery scope', async ({ browser }) => {
  const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'matro-logout-ui-'));
  const { app, server, db } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} }, movieRequests: { env: {} } });
  let context;
  try {
    const viewer = await app.createUser('viewer', 'logout-ui-password', 'viewer');
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 375, height: 800 } });
    const page = await context.newPage();
    await page.goto(base);
    const signIn = async () => {
      await page.getByRole('textbox', { name: 'Username', exact: true }).fill('viewer');
      const password = page.getByLabel('Password', { exact: true });
      await password.fill('logout-ui-password');
      await password.press('Enter');
      await expect(page.getByRole('button', { name: 'Profile: viewer' })).toBeVisible();
    };
    await page.setViewportSize({ width: 375, height: 800 });
    await signIn();
    await page.evaluate(() => window.matroTheme.set('light'));
    const originalScope = await page.evaluate(() => window.matro.recoveryScope);
    expect(originalScope).toMatch(/^account-v2:[a-f0-9]{32}$/);
    const originalCookie = (await page.context().cookies(base)).find(cookie => cookie.name === 'matro_session');
    expect(originalCookie.httpOnly).toBe(true);

    await page.route('**/api/logout', route => route.abort());
    await page.getByRole('button', { name: 'Profile: viewer' }).press('Enter');
    await page.getByRole('button', { name: 'Sign out', exact: true }).press('Enter');
    const leaving = page.getByRole('dialog', { name: 'Sign out?' });
    await expect(leaving).toContainText('Titles saved on this device stay here.');
    await expect(leaving.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(leaving).toHaveCount(0);
    await page.getByRole('button', { name: 'Sign out', exact: true }).press('Enter');
    await leaving.getByRole('button', { name: 'Sign out', exact: true }).press('Enter');
    const loginButton = page.getByRole('button', { name: 'Sign in', exact: true });
    await expect(loginButton).toBeVisible();
    expect((await (await page.request.get(base + '/api/status')).json()).user.username).toBe('viewer');
    await page.reload();
    await expect(loginButton).toBeVisible();
    await expect(page.getByRole('button', { name: 'Profile: viewer' })).toHaveCount(0);

    await page.unroute('**/api/logout');
    await page.reload();
    await expect(loginButton).toBeVisible();
    expect((await page.context().cookies(base)).find(cookie => cookie.name === 'matro_session')).toBeUndefined();
    expect(await page.evaluate(() => localStorage.getItem('matro.pending-logout'))).toBeNull();
    const revoked = await fetch(base + '/api/me', { headers: { cookie: `matro_session=${originalCookie.value}` } });
    expect(revoked.status).toBe(401);

    db.prepare('DELETE FROM users WHERE id = ?').run(viewer);
    await app.createUser('viewer', 'logout-ui-password', 'viewer');
    await page.setViewportSize({ width: 1200, height: 850 });
    await signIn();
    await page.evaluate(() => window.matroTheme.set('dark'));
    expect(await page.evaluate(() => window.matro.recoveryScope)).not.toBe(originalScope);
  } finally {
    await context?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('viewers request a movie and the owner searches for a release without starting a transfer', async ({ browser }) => {
  const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'matro-request-ui-'));
  const queries = [], hash = 'a'.repeat(40);
  const { app, server, db } = createApp({
    dataDir: path.join(root, 'data'), tmdb: { env: {} }, movieRequests: { env: {} },
    downloads: { catalog: 'https://catalog.example/', imdb: false, fetch: async url => {
      const parsed = new URL(url);
      if (parsed.pathname === '/search/shows') return Response.json([{ show: { id: 7, name: 'Another Show', externals: { imdb: 'tt1234567' } } }]);
      if (parsed.pathname === '/shows/7/episodes') return Response.json([1, 2].map(number => ({ season: 2, number })));
      if (parsed.pathname === '/api/v1/search/') {
        expect(parsed.searchParams.get('season')).toBe('2');
        return Response.json({ results: [{ id: 'pack', name: 'Another Show S02 Complete', imdb: 'tt1234567', infoHash: hash,
          magnet: `magnet:?xt=urn:btih:${hash}`, url: 'https://therarbg.com/post-detail/pack/another-show/', seeders: 12 }] });
      }
      if (parsed.pathname === '/post-detail/pack/another-show/') return Response.json({ eid: 'pack', info_hash: hash,
        files: [1, 2].map(number => ({ name: `Another.Show.S02E0${number}.mkv`, size: 100 })) });
      if (parsed.pathname === '/api/get-torrents') return Response.json({ torrents_count: 1, torrents: [{ hash: 'b'.repeat(40),
        imdb_id: '1234567', filename: 'Another.Show.S02E01.1080p.mkv', season: '2', episode: '1' }] });
      expect(parsed.pathname).toBe('/list_movies.json');
      queries.push(parsed.searchParams.get('query_term'));
      return Response.json({ status: 'ok', data: { movie_count: 1, movies: [
        { id: 1, title: 'The Example', year: 2024, torrents: [{ hash, quality: '1080p', seeds: 23 }] },
      ] } });
    } },
  });
  let context;
  try {
    await app.createUser('head', 'local-recovery-test', 'admin');
    const viewer = await app.createUser('viewer', 'local-recovery-test', 'viewer');
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 375, height: 800 } });
    const page = await context.newPage();
    // Speed up the 8s live-refresh poll for movie requests without affecting any other timers.
    await page.addInitScript(() => {
      const raw = window.setInterval;
      window.setInterval = (fn, ms, ...args) => raw(fn, ms === 8000 ? 150 : ms, ...args);
    });
    await page.goto(base);
    async function signIn(name) {
      await page.getByRole('textbox', { name: 'Username', exact: true }).fill(name);
      await page.getByLabel('Password', { exact: true }).fill('local-recovery-test');
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    }
    await page.setViewportSize({ width: 375, height: 800 });
    await signIn('viewer');
    await page.evaluate(() => window.matroTheme.set('light'));
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    // A viewer's settings page: the account, playback, appearance, library and about. No host, no folders, and no gear on a server.
    await expect(page.getByRole('button', { name: 'Settings', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Profile: viewer' }).press('Enter');
    const viewerSettings = page.getByRole('dialog', { name: 'Profile and settings' });
    await expect(viewerSettings).toBeVisible();
    await expect(viewerSettings.getByRole('navigation').getByRole('button')).toHaveText(['You', 'Playback', 'Appearance', 'Library', 'About']);
    await expect(viewerSettings.getByRole('switch', { name: 'Check for updates' })).toHaveCount(0);
    await expect(viewerSettings.getByRole('button', { name: /^Folders/ })).toHaveCount(0);
    await expect(viewerSettings.getByRole('button', { name: /^Download to the server/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(viewerSettings).toHaveCount(0);
    // Saved titles are for everyone: the viewer has the Downloads tab, and it is the offline page.
    await page.getByRole('button', { name: 'Downloads', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Downloads', exact: true })).toBeVisible();
    await expect(page.locator('#saved-downloads')).toBeVisible();
    // The new page brings a new dock: focus stays on the pressed tab, so the keyboard can carry on from there.
    const downloadsTab = page.getByRole('button', { name: 'Downloads', exact: true });
    await downloadsTab.press('Enter');
    await expect(downloadsTab).not.toHaveAttribute('aria-current');
    await expect(downloadsTab).toBeFocused();
    const requestTab = page.getByRole('button', { name: 'Request a movie', exact: true });
    await requestTab.focus();
    await page.keyboard.press('Enter');
    await page.getByLabel('Movie title').fill('The Example');
    await page.getByLabel('Release year (optional)').fill('2024');
    await page.getByLabel('Release year (optional)').press('Enter');
    await expect(page.getByText('Request sent.', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'The Example (2024)' })).toBeVisible();
    expect(await page.locator('#movie-requests').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(queries).toEqual([]);

    await page.getByLabel('Movie title').fill('Withdraw this request');
    await page.getByRole('button', { name: 'Send request', exact: true }).click();
    await page.getByRole('button', { name: 'Remove request for Withdraw this request' }).press('Enter');
    const confirmation = page.getByRole('dialog', { name: 'Remove movie request?' });
    await expect(confirmation.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await confirmation.getByRole('button', { name: 'Remove request', exact: true }).press('Enter');
    await expect(page.getByText('Request removed.', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Withdraw this request' })).toHaveCount(0);

    await expect(page.locator('.request-status.pending')).toHaveText('Waiting');
    await page.getByRole('button', { name: 'Season', exact: true }).click();
    await page.getByLabel('Series title').fill('Another Show');
    await page.getByLabel('Season number').fill('2');
    await page.getByRole('button', { name: 'Send request', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Another Show' })).toBeVisible();
    await expect(page.getByText(/· Season 2$/)).toBeVisible();

    await page.getByRole('button', { name: 'Profile: viewer' }).click();
    await signOut(page);
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
    await page.setViewportSize({ width: 1200, height: 850 });
    await page.goto(base + '/?view=movie-requests');
    await expect(page).toHaveURL(base + '/?view=movie-requests');
    await signIn('head');
    await expect(page.getByRole('heading', { name: 'Movie requests', exact: true })).toBeVisible();
    await page.evaluate(() => window.matroTheme.set('dark'));
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.getByRole('button', { name: 'Send request' })).toHaveCount(0);
    await expect(page.getByText(/^viewer · /).first()).toBeVisible();
    await page.getByRole('button', { name: 'Search releases for The Example (2024)' }).click();
    await expect(page.getByRole('searchbox', { name: 'Search movie torrents' })).toHaveValue('The Example');
    await expect(page.getByRole('button', { name: /The Example/ }).first()).toBeVisible();
    await expect.poll(() => queries).toContain('The Example');
    expect((await app.downloads.jobs('server')).length).toBe(0);
    // The host's downloads sit beside the requests: the search runs there and the request stays picked.
    await expect(page.locator('.requests-split #download-browser')).toHaveCount(1);
    await expect(page.locator('.movie-request-row[aria-current="true"]')).toContainText('The Example (2024)');
    await page.getByRole('button', { name: 'Search releases for Another Show' }).click();
    await page.locator('.download-series').press('Enter');
    const seasonDialog = page.getByRole('dialog', { name: 'Another Show' });
    await expect(seasonDialog.getByLabel('Season', { exact: true })).toHaveValue('2');
    await expect(seasonDialog.getByText('The RarBg · 12 seeds · 2 verified episodes')).toBeVisible();
    await expect(seasonDialog.locator('.series-release')).toHaveCount(0);
    await seasonDialog.getByLabel('Episode', { exact: true }).fill('1');
    await seasonDialog.getByLabel('Episode', { exact: true }).press('Enter');
    await expect(seasonDialog.locator('.series-release')).toContainText('S02E01');
    expect(await app.downloads.jobs('server')).toHaveLength(0);
    // Close the series dialog; the requests are still beside it.
    await page.keyboard.press('Escape');
    await expect(seasonDialog).toHaveCount(0);
    await page.getByRole('button', { name: 'Decline Another Show' }).click();
    await expect(page.getByText('Another Show declined.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Mark The Example (2024) handled' }).click();
    await expect(page.getByText('Nothing waiting', { exact: true })).toBeVisible();
    await expect(page.getByText('Requests from the people you share with show up here.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'The Example (2024)' })).toBeVisible();
    const removeHandled = page.getByRole('button', { name: 'Remove request for The Example (2024)' });
    await removeHandled.click();
    await confirmation.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('heading', { name: 'The Example (2024)' })).toBeVisible();
    await removeHandled.click();
    await confirmation.getByRole('button', { name: 'Remove request', exact: true }).click();
    await page.getByRole('button', { name: 'Remove request for Another Show' }).click();
    await confirmation.getByRole('button', { name: 'Remove request', exact: true }).click();
    await expect(page.getByText('Nothing handled yet', { exact: true })).toBeVisible();
    await expect(page.getByText('Handled requests are kept here for a while.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'The Example (2024)' })).toHaveCount(0);
    // The list keeps itself current: a request sent from elsewhere shows up without a refresh.
    await app.movieRequests.submit({ id: viewer }, { title: 'Arrives on its own' });
    await expect(page.getByRole('heading', { name: 'Arrives on its own' })).toBeVisible({ timeout: 15000 });
  } finally {
    await context?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

async function resumeAfterCrash(page) {
  const username = page.getByRole('textbox', { name: 'Username', exact: true });
  const resume = page.getByRole('button', { name: 'Resume watching', exact: true });
  await expect(username.or(resume).first()).toBeVisible();
  // A replacement window can ask the same account to sign in again.
  if (await username.isVisible()) {
    await username.fill('head');
    await page.getByLabel('Password', { exact: true }).fill('local-recovery-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  }
  await resume.click();
}

async function playAndPauseAfterAdvance(page) {
  // Pause in the renderer as soon as the media clock advances. The play
  // controls can auto-hide before a second Playwright click reaches them.
  await page.evaluate(() => {
    const pauseAfterAdvance = event => {
      const video = event.target;
      if (!(video instanceof HTMLVideoElement) || video.currentTime <= .2) return;
      video.pause();
      document.removeEventListener('timeupdate', pauseAfterAdvance, true);
    };
    document.addEventListener('timeupdate', pauseAfterAdvance, true);
  });
  await page.locator('.detail-actions').getByRole('button', { name: /^(Play now|Resume .+)$/ }).click();
  await expect.poll(() => page.locator('video').evaluate(v => v.paused && v.currentTime > .2 && v.currentTime < 3)).toBe(true);
}

/** Wake auto-hidden player controls if needed and click the Pause button. */
async function pauseFromControls(page) {
  await page.locator('.stage').hover();
  const pause = page.getByRole('button', { name: 'Pause', exact: true });
  await pause.scrollIntoViewIfNeeded();
  await expect(pause).toBeVisible();
  await expect(pause).toBeEnabled();
  await pause.click();
  await expect.poll(() => page.locator('video').evaluate(video => video.paused)).toBe(true);
}

for (const scenario of ['new movie', 'resumed movie', 'rewatching', 'missing media events']) test(`passive playback saves and recovers after a crash: ${scenario}`, async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'crash-ui-'));
  const media = path.join(root, 'media'); await fs.mkdir(media); await fs.copyFile(f.mkv, path.join(media, 'Northbound.mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    const userId = await app.createUser('head', 'local-recovery-test', 'admin'); await library.addFolder(media);
    if (scenario === 'resumed movie' || scenario === 'rewatching') {
      const id = db.prepare('SELECT id FROM items LIMIT 1').get().id;
      db.prepare('INSERT INTO user_state (user_id, data, updated) VALUES (?, ?, ?)').run(userId, JSON.stringify({ progress: { [id]: { position: scenario === 'rewatching' ? 12 : 2.123, duration: 12, completed: scenario === 'rewatching', updated: Date.now() } } }), Date.now());
    }
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: base, MATRO_METADATA: 'off' }; delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    let page = await browser.firstWindow();
    if (scenario === 'missing media events') await page.evaluate(() => {
      const listen = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function(type, ...args) { if (this instanceof HTMLVideoElement && type === 'timeupdate') return; return listen.call(this, type, ...args); };
    });
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('local-recovery-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.locator('.detail-actions').getByRole('button', { name: /^(Play now|Resume .+)$/ }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.2);
    const itemId = db.prepare('SELECT id FROM items LIMIT 1').get().id;
    const saved = () => JSON.parse(db.prepare('SELECT data FROM user_state WHERE user_id = ?').get(userId)?.data || '{}').progress?.[itemId];
    const local = () => page.evaluate(id => Object.keys(localStorage).filter(key => key.startsWith('matro:recovery:v1:') && key.endsWith(':' + id)).map(key => JSON.parse(localStorage.getItem(key)))[0], itemId);
    const firstTarget = scenario === 'resumed movie' ? 3.2 : 1.2;
    await expect.poll(async () => (await local())?.position || 0).toBeGreaterThan(firstTarget);
    await expect.poll(() => saved()?.position || 0).toBeGreaterThan(firstTarget);
    // Neither pausing nor seeking has occurred. Now lose the server and let playback advance.
    let blocked = true;
    const handle = server.listeners('request')[0]; server.removeListener('request', handle);
    server.on('request', (req, res) => {
      if (blocked && req.method === 'PUT' && req.url === '/api/state') { req.resume(); res.writeHead(503).end('{}'); }
      else handle(req, res);
    });
    const before = (await local()).position;
    await expect.poll(async () => (await local())?.position || 0).toBeGreaterThan(before + 1.2);
    const checkpoint = await local();
    expect(checkpoint.updated).toBeGreaterThan(saved().updated);
    expect(checkpoint.completed).toBe(false);
    const crash = page.waitForEvent('crash');
    await browser.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer()); await crash;
    blocked = false;
    const opened = browser.waitForEvent('window');
    await browser.evaluate(async ({ BrowserWindow }, base) => {
      const old = BrowserWindow.getAllWindows()[0], next = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
      old.destroy(); await next.loadURL(base);
    }, base);
    page = await opened;
    await resumeAfterCrash(page);
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    await expect.poll(async () => Number((await page.locator('#position').textContent()).split(':').at(-1))).toBeGreaterThanOrEqual(Math.floor(checkpoint.position));
    await expect.poll(() => saved()?.position || 0).toBeGreaterThanOrEqual(checkpoint.position - .3);
    expect(saved().position).toBeLessThan(checkpoint.position + 3);

  } finally {
    await browser?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('a renderer crash restores the local movie position even when server saves fail', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'crash-ui-'));
  const media = path.join(root, 'media'); await fs.mkdir(media); await fs.copyFile(f.mkv, path.join(media, 'Northbound.mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    const userId = await app.createUser('head', 'local-recovery-test', 'admin'); await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: base, MATRO_METADATA: 'off' }; delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    let page = await browser.firstWindow();
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('local-recovery-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await playAndPauseAfterAdvance(page);
    const itemId = db.prepare('SELECT id FROM items LIMIT 1').get().id;
    const serverProgress = () => JSON.parse(db.prepare('SELECT data FROM user_state WHERE user_id = ?').get(userId)?.data || '{}').progress?.[itemId];
    await expect.poll(() => serverProgress()?.position || 0).toBeGreaterThan(0);
    let blockSaves = true;
    const handleRequest = server.listeners('request')[0]; server.removeListener('request', handleRequest);
    server.on('request', (req, res) => {
      if (blockSaves && req.method === 'PUT' && req.url === '/api/state') { req.resume(); res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":"test: save unavailable"}'); }
      else handleRequest(req, res);
    });
    await page.locator('#seek').evaluate(el => { el.value = '6'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    const localCheckpoint = () => page.evaluate(id => Object.keys(localStorage).filter(key => key.startsWith('matro:recovery:v1:') && key.endsWith(':' + id)).map(key => JSON.parse(localStorage.getItem(key))).find(entry => entry.position >= 5.9 && entry.position <= 6.1), itemId);
    await expect.poll(localCheckpoint).toBeTruthy();
    const recoveredAt = (await localCheckpoint()).updated;
    const durableCheckpoint = () => page.evaluate(id => new Promise((resolve, reject) => {
      const key = Object.keys(localStorage).find(key => key.startsWith('matro:recovery:v1:') && key.endsWith(':' + id));
      const request = indexedDB.open('matro-playback-recovery');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result, tx = db.transaction('checkpoints', 'readonly');
        const entry = tx.objectStore('checkpoints').get(key);
        tx.oncomplete = () => { db.close(); resolve(entry.result); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      };
    }), itemId);
    await expect.poll(async () => {
      const checkpoint = await durableCheckpoint();
      return {
        nearSeek: checkpoint?.position >= 5.9 && checkpoint.position <= 6.1,
        newer: checkpoint?.updated >= recoveredAt && checkpoint.updated > (serverProgress()?.updated || 0),
        completed: checkpoint?.completed
      };
    }).toEqual({ nearSeek: true, newer: true, completed: false });
    // Model the crash that loses the quick localStorage write before it reaches
    // disk. Recovery must still read the completed IndexedDB transaction.
    await page.evaluate(id => { for (const key of Object.keys(localStorage)) if (key.startsWith('matro:recovery:v1:') && key.endsWith(':' + id)) localStorage.removeItem(key); }, itemId);
    const crashed = page.waitForEvent('crash');
    await browser.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer());
    await crashed;
    blockSaves = false;
    const reopened = browser.waitForEvent('window');
    await browser.evaluate(async ({ BrowserWindow }, base) => {
      const old = BrowserWindow.getAllWindows()[0];
      const next = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
      old.destroy(); await next.loadURL(base);
    }, base);
    page = await reopened;
    await resumeAfterCrash(page);
    await expect(page.locator('#position')).toHaveText('0:06');
    await expect.poll(() => serverProgress()?.updated || 0).toBeGreaterThanOrEqual(recoveredAt);
  } finally {
    await browser?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

for (const kind of ['movie', 'episode']) test(`leaving playback keeps the latest saved ${kind} position`, async ({ browser }) => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'passive-exit-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  await fs.copyFile(f.mkv, path.join(media, kind === 'movie' ? 'Northbound.mkv' : 'Northbound.S01E01.mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let context, releaseStop, releaseSave;
  try {
    const userId = await app.createUser('head', 'passive-exit-test', 'admin');
    await library.addFolder(media);
    const id = db.prepare('SELECT id FROM items LIMIT 1').get().id;
    const saved = () => JSON.parse(db.prepare('SELECT data FROM user_state WHERE user_id = ?').get(userId)?.data || '{}').progress?.[id]?.position || 0;
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    if (kind === 'episode') {
      await page.addInitScript(() => {
        const raw = window.setTimeout;
        window.setTimeout = (fn, ms, ...args) => raw(fn, ms === 5000 ? 150 : ms, ...args);
      });
    }
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('passive-exit-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    if (kind === 'episode') {
      let scanner = { message: 'Scanning · Northbound · 35%', ready: 1, total: 3, complete: false };
      await page.route('**/api/segments', route => route.fulfill({ json: { scanner, markers: {} } }));
      await page.locator('.dock [data-tab="show"]').click();
      const scan = page.getByRole('region', { name: 'Intro & outro scanning' });
      await expect(scan.getByText('1 of 3 episodes checked')).toBeVisible();
      await expect(scan.getByText('Scanning · Northbound · 35%')).toBeVisible();
      scanner = { message: 'Checking full episode', ready: 3, total: 3, complete: false };
      await expect(scan.getByText('3 of 3 episodes checked')).toBeVisible({ timeout: 10000 });
      scanner = { message: 'Background scan complete', ready: 3, total: 3, complete: true };
      await expect(scan).toBeHidden({ timeout: 10000 });
    }
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    const clickedPosition = kind === 'movie' ? 4 : 0;
    if (clickedPosition) {
      await expect.poll(() => page.locator('video').evaluate(video => video.currentTime)).toBeGreaterThan(.2);
      await page.locator('#seek').evaluate((seek, target) => {
        seek.value = target;
        seek.dispatchEvent(new Event('change', { bubbles: true }));
      }, clickedPosition);
    }
    await expect.poll(saved, { timeout: 10000 }).toBeGreaterThan(clickedPosition + 1.2);
    // The clock on screen follows timeupdate, so it may trail the saved position by a tick: wait for it on its own.
    const shown = async () => Number((await page.locator('#position').textContent()).split(':').at(-1));
    await expect.poll(shown).toBeGreaterThanOrEqual(clickedPosition + 1);
    const before = saved();
    const stop = new Promise(resolve => { releaseStop = resolve; });
    await page.route('**/api/playback/stop', async route => { await stop; await route.continue(); });
    await page.locator('video').evaluate(v => v.addEventListener('emptied', () => { v.dataset.reset = 'true'; }, { once: true }));
    // The save on the way out is slow too. Playing on behind it would reach a position that is never sent.
    const save = new Promise(resolve => { releaseSave = resolve; });
    await page.route('**/api/state', async route => { await save; await route.continue(); });
    await page.keyboard.press('Escape');
    await expect.poll(() => page.locator('video').evaluate(video => video.paused)).toBe(true);
    releaseSave();
    // Keep the player mounted after load() reset the decoder and delivered its
    // pause/timeupdate events, as happens on a slow connection to the server.
    await expect(page.locator('video')).toHaveAttribute('data-reset', 'true');
    expect(await shown()).toBeGreaterThanOrEqual(clickedPosition + 1);
    releaseStop();
    await expect(page.locator('video')).toHaveCount(0);
    expect(saved()).toBeGreaterThanOrEqual(before);
    await expect(page.locator('.detail-actions').getByRole('button', { name: /^Resume / })).toBeVisible();
  } finally {
    releaseStop?.(); releaseSave?.(); await context?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('every way out of the player lands on the title page, and one Back leaves it', async ({ browser }) => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'web-return-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  await fs.copyFile(f.mkv, path.join(media, 'Northbound.mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let context;
  try {
    await app.createUser('head', 'fixture-web-return', 'admin');
    await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('fixture-web-return');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    const player = page.locator('.player-layout'), details = page.locator('#detail-overlay'), back = page.getByRole('button', { name: 'Back (Esc)' });
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    const exits = [() => back.click(), () => page.keyboard.press('Escape'), () => page.goBack(),
      // Chrome's own Back button can jump past an entry.
      () => page.evaluate(() => history.go(-2)),
      // A double click: the second one lands on the title page's Back, which sits where the player's was.
      async () => { const { x, y, width, height } = await back.boundingBox(), twice = () => page.mouse.click(x + width / 2, y + height / 2); await twice(); await page.waitForTimeout(100); await twice(); }];
    for (const exit of exits) {
      await page.locator('.detail-actions').getByRole('button', { name: /^(Play now|Resume .+)$/ }).click();
      await expect(back).toBeVisible();
      await exit();
      await expect(player).toHaveCount(0);
      await expect(details).toBeVisible();
      // One Back from the title page is home again, and Forward reopens the page for the next round.
      await page.goBack();
      await expect(details).toHaveCount(0);
      await expect(player).toHaveCount(0);
      await page.goForward();
      await expect(details).toBeVisible();
    }
  } finally {
    await context?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('the latest playback selection wins and a stale receiver cannot write into a new account', async ({ browser }) => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'watch-sync-'));
  const media = path.join(root, 'media', 'SyncShow');
  await fs.mkdir(media, { recursive: true });
  for (const [ep, name] of [['S01E01', 'Alpha'], ['S01E02', 'Beta'], ['S01E03', 'Gamma']]) {
    await fs.copyFile(f.mkv, path.join(media, `SyncShow.${ep}.${name}.mkv`));
  }
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let context;
  try {
    const head = await app.createUser('head', 'watch-sync-test', 'admin');
    const viewer = await app.createUser('viewer', 'watch-sync-test', 'viewer');
    await library.addFolder(path.join(root, 'media'));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(base);
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('watch-sync-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Profile: head' }).waitFor();
    const ids = await page.evaluate(async () => {
      const { items } = await fetch('/api/library').then(res => res.json());
      return Object.fromEntries(items.map(item => [item.title.split(' ').at(-1), item.id]));
    });
    await page.getByRole('button', { name: 'Open SyncShow', exact: true }).click();
    await playAndPauseAfterAdvance(page);
    await page.getByRole('button', { name: 'Up next', exact: true }).click();
    await page.evaluate(({ Beta, Gamma }) => {
      const original = window.matro.save;
      window.matro.save = (...args) => {
        window.matro.save = original;
        return new Promise((resolve, reject) => { window.releaseCheckpoint = () => original(...args).then(resolve, reject); });
      };
      const video = document.querySelector('video'), time = video.currentTime;
      Object.defineProperty(video, 'currentTime', { configurable: true, get: () => time + 1 });
      document.querySelector(`.qplay[data-play="${Beta}"]`).click();
      document.querySelector(`.qplay[data-play="${Gamma}"]`).click();
      delete video.currentTime;
    }, ids);
    await expect(page.getByRole('heading', { name: 'Gamma', exact: true })).toBeVisible();
    await page.evaluate(() => window.releaseCheckpoint());
    await expect(page.getByRole('heading', { name: 'Gamma', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Beta', exact: true })).toHaveCount(0);
    const player = page.locator('video');
    await expect.poll(() => player.evaluate(video => video.currentTime)).toBeGreaterThan(.2);
    await pauseFromControls(page);

    const rejected = page.waitForResponse(res => res.url().endsWith('/api/state') && res.status() === 409 && res.request().headers()['x-matro-account'] === String(head)
      && res.request().postDataJSON()?.preferences?.volume === .1);
    // Another tab signs in as someone else, and this page saves before any of its own requests notices and reloads it.
    expect(await page.evaluate(async () => {
      const { ok } = await fetch('/api/login', { method: 'POST', headers: { 'x-matro': '1', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'viewer', password: 'watch-sync-test' }) });
      void window.matro.savePreferences({ volume: .1 }).catch(() => {});
      return ok;
    })).toBe(true);
    await rejected;
    await expect(page.getByRole('button', { name: 'Profile: viewer' })).toBeVisible();
    expect(db.prepare('SELECT data FROM user_state WHERE user_id = ?').get(viewer)).toBeUndefined();
  } finally {
    await context?.close(); app.scanner.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('Vite production UI signs in, plays through the HTTP adapter and saves progress', async ({ browser }) => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'web-ui-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  await fs.copyFile(f.mkv, path.join(media, 'Northbound.mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let context;
  try {
    await app.createUser('head', 'native-and-web-test', 'admin');
    await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });
    const page = await context.newPage(), errors = [];
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    page.on('pageerror', e => errors.push(e.message));
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('native-and-web-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Open Northbound', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Profile: head' }).click();
    const headSettings = page.getByRole('dialog', { name: 'Profile and settings' });
    await expect(headSettings).toContainText(`Matro ${require('../package.json').version}`);
    await expect(headSettings).not.toContainText('No account, no uploads.');
    await expect(headSettings.getByRole('navigation').getByRole('button')).toHaveText(['You', 'Playback', 'Appearance', 'Library', 'People and host', 'About']);
    await headSettings.getByRole('button', { name: /^Folders/ }).click();
    await expect(headSettings.getByRole('heading', { name: 'Folders' })).toBeVisible();
    await headSettings.getByRole('button', { name: '‹ Settings' }).click();
    await headSettings.getByRole('button', { name: /^Download to the server/ }).click();
    await expect(headSettings.locator('#download-browser')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(headSettings.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(headSettings).toHaveCount(0);
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.locator('.detail-actions').getByRole('button', { name: /^(Play now|Resume .+)$/ }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.2);
    await pauseFromControls(page);
    // Pausing the decoder must not stop downloading the rest of the movie.
    await expect(page.locator('video')).toHaveAttribute('data-buffer-complete', 'true');
    expect(await page.locator('video').evaluate(v => v.src.startsWith('blob:'))).toBe(true);
    await page.setViewportSize({ width: 375, height: 800 });
    await page.evaluate(() => window.matroTheme.set('light'));
    // The chrome names the picture size only; quality and playback info live in the settings menu.
    await expect(page.locator('.player-heading')).not.toContainText(/MKV|MP4|AAC|H264/i);
    await page.getByRole('button', { name: 'Playback settings', exact: true }).click();
    await expect(page.getByRole('button', { name: /^Playback info Remux/ })).toBeVisible();
    await page.getByRole('button', { name: /^Quality/ }).click();
    await expect(page.getByRole('button', { name: /^Auto/ })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Close playback settings' }).click();
    await page.getByRole('button', { name: 'Audio and subtitles', exact: true }).click();
    const subtitle = page.locator('[data-subtitle="3"]');
    await subtitle.click();
    await expect(subtitle).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#seek').evaluate(el => { el.value = '6'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    await expect(page.locator('#subtitle-caption')).toHaveText('Subtitles after a seek.');
    await expect.poll(() => page.locator('video').evaluate(v => v.paused)).toBe(true);
    const at = await page.locator('#position').textContent();
    await page.getByRole('button', { name: /^Timing & style/ }).click();
    const y = page.getByRole('slider', { name: 'Vertical subtitle position' });
    await y.press('Home');
    await y.press('PageUp');
    await expect(y).toHaveValue('10');
    await expect(page.locator('#position')).toHaveText(at);
    await expect(page.locator('#subtitle-caption')).toHaveText('Subtitles after a seek.');

    await page.getByRole('button', { name: 'Close audio and subtitles' }).click();
    await page.getByRole('button', { name: 'Playback settings', exact: true }).click();
    await page.getByRole('button', { name: /^Quality/ }).click();
    // A 360p source lists no smaller tier: Original (named by its size) and Auto. Choosing Original restarts the stream uncapped.
    await expect(page.locator('[data-quality] .row-label')).toHaveText(['Original · SD', 'Auto']);
    const tier = page.getByRole('button', { name: /^Original/ });
    const switched = page.waitForResponse(response => /\/(transcode|direct)\?/.test(response.url()) && !new URL(response.url()).searchParams.has('quality'));
    await tier.press('Enter');
    expect((await switched).ok()).toBe(true);
    await expect(tier).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#position')).toHaveText('0:06');
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Close playback settings' }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('video')).toHaveCount(0);
    const saved = await page.evaluate(async () => (await (await fetch('/api/library')).json()).progress);
    expect(Object.values(saved).some(p => p.position >= 5.9)).toBe(true);
    await page.reload();
    await page.getByRole('button', { name: 'Resume watching', exact: true }).first().click();
    await page.getByRole('button', { name: 'Audio and subtitles', exact: true }).click();
    await page.getByRole('button', { name: /^Timing & style/ }).click();
    await expect(y).toHaveValue('10');
    await page.getByRole('button', { name: 'Close audio and subtitles' }).click();
    await page.getByRole('button', { name: 'Playback settings', exact: true }).click();
    await page.getByRole('button', { name: /^Quality Original · SD/ }).click();
    await expect(tier).toHaveAttribute('aria-pressed', 'true');
    expect(errors).toEqual([]);
  } finally {
    await context?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('a receiver plays saved media during an outage and syncs offline changes after reconnecting', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'offline-ui-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  await fs.copyFile(f.mkv, path.join(media, 'Northbound.mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  const respond = server.listeners('request')[0];
  let disconnected = false, hangPlayback = false, rejectedUploads = 0, browser;
  server.removeListener('request', respond);
  server.on('request', (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (disconnected) { req.socket.destroy(); return; }
    if (hangPlayback && /\/(?:info|state|stop)$/.test(url.pathname)) return;
    if (req.method === 'POST' && url.searchParams.get('filename') === 'rejected.srt') {
      rejectedUploads++;
      res.writeHead(422, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Subtitle rejected by the server.' }));
      return;
    }
    void respond(req, res);
  });
  try {
    await app.createUser('head', 'offline-receiver-test', 'admin'); await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_METADATA: 'off',
      MATRO_SERVER_URL: `http://127.0.0.1:${server.address().port}` }; delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, '..')], env });
    const page = await browser.firstWindow();
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('offline-receiver-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.locator('.receiver-account-name')).toHaveText('head');
    await page.evaluate(() => window.matroTheme.set('dark'));
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Save offline', exact: true }).click();
    const optionsDialog = page.getByRole('dialog', { name: 'Save offline' });
    await expect(optionsDialog.getByRole('group', { name: 'Subtitles to save' }).getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed', 'true');
    // Audio chips are multiple choice: add the dub, then drop the original to keep only the dub.
    await optionsDialog.getByRole('button', { name: 'Polish · Dub' }).click();
    await optionsDialog.getByRole('button', { name: 'English · Original mix' }).click();
    await expect(optionsDialog.locator('select[aria-label="Resolution"]')).toHaveCount(0); // a 360p picture has nothing smaller to offer
    await optionsDialog.getByRole('button', { name: 'Start download' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Northbound is ready offline' })).toBeVisible();
    const source = await page.evaluate(async () => {
      const { items: [item] } = await window.matro.load();
      return [item.sourceRevision, (await window.matro.savedPlayback(item.id)).sourceRevision];
    });
    expect(source[0]).toBeTruthy();
    expect(source[1]).toBe(source[0]);
    await expect(page.getByRole('button', { name: 'Saved offline', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Remove from this device', exact: true })).toBeVisible();
    await expect(optionsDialog).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    // The player asks the server what the title has now, but a server that never answers holds the copy up for a few seconds at most.
    hangPlayback = true;
    await page.locator('.detail-actions').getByRole('button', { name: /^(Play now|Resume .+)$/ }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime), { timeout: 8000 }).toBeGreaterThan(.2);
    expect(await page.locator('video').evaluate(v => v.src.startsWith('blob:'))).toBe(true);
    // A copy made from some other file claims a wrong length: the player must measure the copy instead.
    await page.evaluate(async () => {
      for (const { name } of await indexedDB.databases()) {
        const db = await new Promise(resolve => { indexedDB.open(name).onsuccess = event => resolve(event.target.result); });
        for (const store of db.objectStoreNames) await new Promise(resolve => {
          const transaction = db.transaction(store, 'readwrite');
          transaction.objectStore(store).openCursor().onsuccess = event => {
            const cursor = event.target.result; if (!cursor) return;
            if (cursor.value?.info?.duration) cursor.update({ ...cursor.value, sourceRevision: 'previous-version', info: { ...cursor.value.info, duration: 5000 } });
            cursor.continue();
          };
          transaction.oncomplete = resolve;
        });
        db.close();
      }
    });

    // A reload, not an app restart: an app started under Playwright with its service worker already installed
    // sometimes never shows a window (0 of 30 starts without Playwright attached did that).
    hangPlayback = false; disconnected = true;
    await page.reload();
    await expect(page.getByRole('button', { name: 'Offline · showing saved titles · Reconnect' })).toBeVisible();
    // The reload was on the player, so it lands on the title page.
    await expect(page.locator('#detail-overlay')).toBeVisible();
    await expect(page.locator('[data-enqueue], [data-action="title-lists"]')).toHaveCount(0);
    await page.locator('.detail-actions').getByRole('button', { name: /^(Play now|Resume .+)$/ }).click();
    await page.getByRole('button', { name: 'Audio and subtitles', exact: true }).click();
    await expect(page.locator('.track-option[data-audio] strong')).toHaveText('Polish');
    await page.getByRole('button', { name: 'Close audio and subtitles' }).click();
    const resumedAt = await page.locator('video').evaluate(v => v.currentTime);
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(resumedAt + .2);
    expect(await page.locator('video').evaluate(v => v.src.startsWith('blob:'))).toBe(true);
    await expect(page.locator('#duration')).toHaveText('0:12');
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    // A film's quiet Mark watched marks it (manual); un-marking asks first on a phone.
    await page.getByRole('button', { name: 'Mark watched', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Mark unwatched', exact: true })).toBeVisible();
    expect(await page.evaluate(async () => Object.values((await window.matro.load()).progress)[0].completed)).toBe(true);
    await page.setViewportSize({ width: 375, height: 800 });
    const unmark = page.getByRole('button', { name: 'Mark unwatched', exact: true });
    const unmarkDialog = page.getByRole('dialog', { name: 'Mark unwatched?' });
    await unmark.click();
    await unmarkDialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(unmark).toBeVisible();
    await unmark.click();
    await unmarkDialog.getByRole('button', { name: 'Mark unwatched', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Mark watched', exact: true })).toBeVisible();
    await page.setViewportSize({ width: 1200, height: 800 });
    expect(await page.evaluate(async () => Object.values((await window.matro.load()).progress)[0].manual)).toBe(true);
    await page.waitForTimeout(450); // a Back right after leaving the player is ignored
    await page.keyboard.press('Escape');
    const removeContinue = page.getByRole('button', { name: 'Remove Northbound from Continue watching' });
    await removeContinue.click();
    await expect(removeContinue).toHaveCount(0);
    for (const name of ['rejected.srt', 'offline.srt']) {
      const queued = page.evaluate(async () => window.matro.loadSubtitle((await window.matro.load()).items[0].id));
      const subtitle = page.getByRole('dialog', { name: 'Add subtitles' });
      await subtitle.locator('input[type=file]').setInputFiles({ name, mimeType: 'text/plain',
        buffer: Buffer.from('1\n00:00:00,100 --> 00:00:02,000\nOffline line\n') });
      await subtitle.getByRole('button', { name: 'Add subtitles' }).click();
      expect((await queued).text).toContain('Offline line');
    }
    await page.getByRole('button', { name: 'Downloads', exact: true }).click();
    const saved = page.locator('#saved-downloads');
    await expect(saved.getByText('Northbound', { exact: true })).toBeVisible();
    await expect(saved.getByRole('status')).toContainText('2 subtitle uploads');
    await saved.getByRole('button', { name: 'Remove', exact: true }).click();
    const removal = page.getByRole('dialog', { name: 'Remove this download?' });
    await expect(removal).toContainText('Northbound will be deleted from this device. You can save it again later.');
    await removal.getByRole('button', { name: 'Cancel' }).click();
    await expect(saved.getByText('Northbound', { exact: true })).toBeVisible();
    await page.locator('.brand[data-tab="home"]').click();
    disconnected = false;
    await page.getByRole('button', { name: 'Offline · showing saved titles · Reconnect' }).click();
    await expect(page.getByRole('button', { name: 'Open Northbound', exact: true })).toBeVisible();
    await expect.poll(() => db.prepare('SELECT count(*) AS total FROM subtitles').get().total).toBe(1);
    const progress = await page.evaluate(async () => Object.values((await (await fetch('/api/library')).json()).progress)[0]);
    expect(progress).toMatchObject({ completed: false, hidden: true, manual: true });
    await page.setViewportSize({ width: 375, height: 800 });
    await page.evaluate(() => window.matroTheme.set('light'));
    await page.getByRole('button', { name: 'Downloads', exact: true }).click();
    await expect(saved.getByText('Subtitle rejected by the server.')).toBeVisible();
    expect(await saved.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await saved.getByRole('button', { name: 'Retry upload' }).press('Enter');
    await expect.poll(() => rejectedUploads).toBe(2);
    await saved.getByRole('button', { name: 'Discard upload' }).press('Enter');
    await expect(saved.getByText('rejected.srt')).toHaveCount(0);
    await page.locator('.brand[data-tab="home"]').click();
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    const remove = page.getByRole('button', { name: 'Remove from this device', exact: true });
    await remove.click();
    await expect(removal).toContainText('Northbound will be deleted from this device. You can save it again later.');
    await removal.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(remove).toBeHidden();
    await expect(page.getByRole('button', { name: 'Save offline', exact: true })).toBeEnabled();
  } finally {
    await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('direct-play resume survives leaving before metadata arrives and resumes at the saved position', async ({ browser }) => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'resume-ui-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  await run(ffmpeg, ['-y', '-v', 'error', '-i', f.mkv, '-map', '0:v:0', '-map', '0:a:0', '-c', 'copy', '-movflags', '+faststart', path.join(media, 'Northbound.mp4')]);
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let context;
  try {
    await app.createUser('head', 'resume-position-test', 'admin'); await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('resume-position-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Open Northbound', exact: true })).toBeVisible();
    await page.evaluate(async () => {
      const data = await (await fetch('/api/library')).json();
      await fetch('/api/state', { method: 'PUT', headers: { 'x-matro': '1', 'content-type': 'application/json' }, body: JSON.stringify({ progress: { [data.items[0].id]: { position: 6, duration: 12, updated: Date.now() } } }) });
    });
    await page.reload();
    let requested, release;
    const started = new Promise(resolve => { requested = resolve; });
    const blocked = new Promise(resolve => { release = resolve; });
    await page.route('**/api/items/*/direct?*', async route => { requested(new URL(route.request().url()).searchParams.get('session')); await blocked; await route.abort(); });
    await page.getByRole('button', { name: 'Resume watching', exact: true }).click();
    expect(await started).toMatch(/^[a-f0-9]{32}$/);
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await expect(page.locator('.shell')).toBeVisible();
    await page.waitForTimeout(450); // a Back right after leaving the player is ignored
    await page.getByRole('button', { name: 'Close details' }).click();
    release();
    const saved = await page.evaluate(async () => (await (await fetch('/api/library')).json()).progress);
    expect(Object.values(saved)[0].position).toBeGreaterThanOrEqual(5.9);
    await page.unroute('**/api/items/*/direct?*');
    await page.locator('.continue-card [data-play]').click();
    await expect.poll(() => page.locator('#video').evaluate(v => v.currentTime)).toBeGreaterThanOrEqual(5.9);
    await expect(page.locator('#video')).toHaveAttribute('src', /\/direct\?/);
  } finally {
    await context?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});


test('subtitles found on the details page are there when the title plays', async ({ browser }) => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'web-subtitle-search-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  await fs.copyFile(f.mkv, path.join(media, 'Northbound.mkv'));
  const provider = async url => {
    const u = new URL(url);
    if (u.searchParams.get('languages') === 'fr') return new Response('', { status: 500 });
    if (u.pathname.endsWith('/subtitles')) return Response.json({ data: [{ attributes: { release: 'Northbound.2020.WEB', language: 'en', files: [{ file_id: 7 }] } }] });
    if (u.pathname.endsWith('/download')) return Response.json({ link: 'https://www.opensubtitles.com/download/x/n.srt' });
    return new Response('1\n00:00:00,000 --> 00:00:30,000\nFound line\n');
  };
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} }, subtitleSearch: { fetch: provider, appKey: 'test-key', requestGap: 0 } });
  let context;
  try {
    await app.createUser('head', 'native-and-web-test', 'admin');
    await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });
    const page = await context.newPage(); // See web-host.cjs.
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('native-and-web-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Find subtitles', exact: true }).click();
    const found = page.getByRole('dialog', { name: 'Find subtitles' });
    // Back closes only the dialog.
    await page.goBack();
    await expect(found).toHaveCount(0);
    await expect(page.locator('#detail-overlay')).toBeVisible();
    await page.getByRole('button', { name: 'Find subtitles', exact: true }).click();
    await found.getByRole('button', { name: /^Northbound\.2020\.WEB/ }).click();
    await expect(found.getByRole('status')).toHaveText('Added. It will be on when you play it.');
    await page.keyboard.press('Escape');
    await expect(found).toHaveCount(0);
    await page.locator('.detail-actions [data-play]').click();
    await expect(page.locator('#subtitle-caption')).toHaveText('Found line');
    await page.getByRole('button', { name: 'Audio and subtitles' }).click();
    await page.getByRole('button', { name: 'Find subtitles online…' }).click();
    await page.goBack();
    await expect(found).toHaveCount(0);
    await expect(page.locator('video')).toHaveCount(1);
    // Settings opened from the player leaves the film: closing Settings must not start it again.
    await page.getByRole('button', { name: 'Find subtitles online…' }).click();
    await dropdown(found.locator('select')).pickValue('fr');
    await found.getByRole('button', { name: 'Open settings' }).click();
    await expect(page.locator('.set-layer')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.set-layer')).toHaveCount(0);
    await expect(page.locator('#detail-overlay')).toBeVisible();
    await page.waitForTimeout(300);
    await expect(page.locator('video')).toHaveCount(0);
    // A reload with the dialog open lands on the details page, and Back from there still leads to the library.
    for (const inPlayer of [false, true]) {
      if (inPlayer) {
        await page.locator('.detail-actions [data-play]').click();
        await page.getByRole('button', { name: 'Audio and subtitles' }).click();
        await page.getByRole('button', { name: 'Find subtitles online…' }).click();
      } else await page.getByRole('button', { name: 'Find subtitles', exact: true }).click();
      await expect(found).toBeVisible();
      await page.reload();
      await expect(page.locator('#detail-overlay')).toBeVisible();
      await page.waitForTimeout(300);
      await expect(page.locator('video')).toHaveCount(0);
    }
    await page.goBack();
    await expect(page.locator('#detail-overlay')).toHaveCount(0);
  } finally {
    await context?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('browser back and forward step through tabs, title details, settings and player', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'web-history-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  await fs.copyFile(f.mkv, path.join(media, 'Northbound.mkv'));
  for (let i = 1; i <= 16; i++) await fs.writeFile(path.join(media, `Northbound ${String(i).padStart(2, '0')}.mkv`), '');
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    await app.createUser('head', 'fixture-web-history', 'admin');
    await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}` };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await page.getByLabel('Username', { exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('fixture-web-history');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Open Northbound', exact: true })).toBeVisible();

    // Open a title detail, press back -> detail closes; forward -> detail reopens.
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await expect(page.locator('#detail-overlay')).toBeVisible();
    await page.goBack();
    await expect(page.locator('#detail-overlay')).toHaveCount(0);
    await page.goForward();
    await expect(page.locator('#detail-overlay')).toBeVisible();
    await page.goBack();
    await expect(page.locator('#detail-overlay')).toHaveCount(0);

    // Switch tabs (Home -> Movies -> Search), back -> Movies -> Home, forward -> Movies -> Search.
    await page.locator('.dock-item[data-tab="movie"]').click();
    await expect(page.locator('.dock-item[data-tab="movie"]')).toHaveAttribute('aria-current', 'page');
    await page.locator('.dock-item[data-tab="search"]').click();
    await expect(page.locator('.dock-item[data-tab="search"]')).toHaveAttribute('aria-current', 'page');
    await page.goBack();
    await expect(page.locator('.dock-item[data-tab="movie"]')).toHaveAttribute('aria-current', 'page');
    await page.goBack();
    await expect(page.locator('.dock-item[aria-current="page"]')).toHaveCount(0);
    await page.goForward();
    await expect(page.locator('.dock-item[data-tab="movie"]')).toHaveAttribute('aria-current', 'page');
    await page.goForward();
    await expect(page.locator('.dock-item[data-tab="search"]')).toHaveAttribute('aria-current', 'page');

    // The settings page opens from the avatar and closes and reopens via back/forward.
    const settings = page.getByRole('dialog', { name: 'Profile and settings' });
    await page.getByRole('button', { name: 'Profile: head' }).click();
    await expect(settings).toBeVisible();
    await page.goBack();
    await expect(settings).toHaveCount(0);
    await page.goForward();
    await expect(settings).toBeVisible();
    await page.goBack();
    await expect(settings).toHaveCount(0);

    // Player -> back returns to detail; mouse app-command works in the receiver window too.
    await page.locator('.brand[data-tab="home"]').click();
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await expect(page.locator('#detail-overlay')).toBeVisible();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await expect(page.locator('.player-layout')).toBeVisible();
    await browser.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].emit('app-command', {}, 'browser-backward'));
    await expect(page.locator('.player-layout')).toHaveCount(0);
    await expect(page.locator('#detail-overlay')).toBeVisible();
    await browser.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].emit('app-command', {}, 'browser-backward'));
    await expect(page.locator('#detail-overlay')).toHaveCount(0);
    await browser.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].emit('app-command', {}, 'browser-forward'));
    await expect(page.locator('#detail-overlay')).toBeVisible();

    // Closing detail with Escape or the close button pops its entry so Back does not reopen it.
    await page.locator('.brand[data-tab="home"]').click();
    await expect(page.locator('#detail-overlay')).toHaveCount(0);
    await page.locator('.dock-item[data-tab="movie"]').click();
    await expect(page.locator('.dock-item[data-tab="movie"]')).toHaveAttribute('aria-current', 'page');
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await expect(page.locator('#detail-overlay')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#detail-overlay')).toHaveCount(0);
    await page.goBack();
    await expect(page.locator('#detail-overlay')).toHaveCount(0);
    await expect(page.locator('.dock-item[data-tab="movie"]')).not.toHaveAttribute('aria-current', 'page');

    await page.locator('.dock-item[data-tab="movie"]').click();
    await expect(page.locator('.dock-item[data-tab="movie"]')).toHaveAttribute('aria-current', 'page');
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await expect(page.locator('#detail-overlay')).toBeVisible();
    await page.locator('[data-action="close-detail"]').click();
    await expect(page.locator('#detail-overlay')).toHaveCount(0);
    await page.goBack();
    await expect(page.locator('#detail-overlay')).toHaveCount(0);

    // Leaving the player via the UI button does not leave a player entry behind for Back to restart.
    await page.locator('.brand[data-tab="home"]').click();
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await expect(page.locator('.player-layout')).toBeVisible();
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await expect(page.locator('.player-layout')).toHaveCount(0);
    await page.goBack();
    await expect(page.locator('.player-layout')).toHaveCount(0);

    // Search query and scroll position are preserved across Back and Forward.
    await page.locator('.brand[data-tab="home"]').click();
    await expect(page.locator('#detail-overlay')).toHaveCount(0);
    await expect(page.locator('.dock-item[aria-current="page"]')).toHaveCount(0);
    await page.locator('.shell').evaluate(el => { el.scrollTop = 180; el.dispatchEvent(new Event('scroll')); });
    await expect.poll(() => page.locator('.shell').evaluate(el => Math.round(el.scrollTop))).toBeGreaterThan(100);
    await page.waitForTimeout(200);
    await page.locator('.dock-item[data-tab="search"]').click();
    await expect(page.locator('#search')).toBeVisible();
    await page.locator('#search').fill('North');
    await expect(page.locator('.card')).toHaveCount(17);
    await page.locator('.shell').evaluate(el => { el.scrollTop = 120; el.dispatchEvent(new Event('scroll')); });
    await expect.poll(() => page.locator('.shell').evaluate(el => Math.round(el.scrollTop))).toBeGreaterThan(60);
    await page.waitForTimeout(200);
    await page.goBack();
    await expect(page.locator('#search')).toHaveCount(0);
    await expect.poll(() => page.locator('.shell').evaluate(el => Math.round(el.scrollTop))).toBeGreaterThan(100);
    await page.goForward();
    await expect(page.locator('#search')).toHaveValue('North');
    await expect.poll(() => page.locator('.shell').evaluate(el => Math.round(el.scrollTop))).toBeGreaterThan(60);
  } finally {
    await browser?.close();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('an added subtitle stays with its episode, the one added last plays, and it survives going offline', async ({ browser }) => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'web-added-subtitle-'));
  const media = path.join(root, 'media'), show = path.join(media, 'Shows', 'Harbor'); await fs.mkdir(show, { recursive: true });
  for (const n of [1, 2]) await fs.copyFile(f.mkv, path.join(show, `Harbor.S01E0${n}.mkv`));
  const result = file_id => ({ attributes: { release: 'Harbor.WEB', language: 'en', files: [{ file_id }] } });
  const provider = async (url, options) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/subtitles')) return Response.json({ data: [result(7), result(8)] });
    if (u.pathname.endsWith('/download')) return Response.json({ link: `https://www.opensubtitles.com/download/x/${JSON.parse(options.body).file_id}.srt` });
    return new Response(`1\n00:00:00,000 --> 00:00:30,000\nFound line ${u.pathname.match(/(\d+)\.srt/)[1]}\n`);
  };
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} }, subtitleSearch: { fetch: provider, appKey: 'test-key', requestGap: 0 } });
  let context;
  try {
    await app.createUser('head', 'native-and-web-test', 'admin');
    await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });
    const page = await context.newPage(); // See web-host.cjs.
    const caption = page.locator('#subtitle-caption');
    const openShow = () => page.getByRole('button', { name: 'Open Harbor', exact: true }).click();
    const play = n => page.locator('#detail-overlay .episode-row').nth(n - 1).click();
    // Chrome may skip an entry on the way back, and Matro then steps forward onto the title's page: a reload waits for that.
    const leave = async () => { await page.goBack(); await expect(page.locator('video')).toHaveCount(0); await expect.poll(() => page.evaluate(() => !!history.state.detail)).toBe(true); };
    const offline = async value => {
      if (value) await page.route('**/api/**', route => route.abort()); else await page.unroute('**/api/**');
      await page.context().setOffline(value);
    };
    // The page itself still comes from the server; only the app's requests fail, as with a lost connection to it.
    const reload = async () => {
      const away = await page.evaluate(() => !navigator.onLine);
      if (away) await page.context().setOffline(false);
      await page.reload();
      await expect(page.getByRole('button', { name: 'Open Harbor', exact: true })).toBeVisible();
      if (away) await page.context().setOffline(true);
    };
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('native-and-web-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await openShow();
    await page.getByRole('button', { name: 'Save episode offline', exact: true }).click();
    await page.getByRole('dialog', { name: 'Save offline' }).getByRole('button', { name: 'Start download' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'ready offline' })).toBeVisible({ timeout: 30000 });
    // Two results with one release name, one after the other: the second is the one that plays.
    await page.getByRole('button', { name: 'Find subtitles for S1 E1' }).click();
    const found = page.getByRole('dialog', { name: 'Find subtitles' });
    for (const n of [0, 1]) {
      await found.getByRole('button', { name: /^Harbor\.WEB/ }).nth(n).click();
      await expect(found.getByRole('status')).toHaveText('Added. It will be on when you play it.');
    }
    await page.keyboard.press('Escape');
    await expect(found).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => !!history.state.dialog)).toBe(false);
    // A2: offline before the library loads again.
    await offline(true); await reload(); await openShow();
    await play(1);
    await expect(caption).toHaveText('Found line 8');
    await leave();
    await offline(false); await reload(); await openShow();
    await play(1);
    await expect(caption).toHaveText('Found line 8');
    await page.getByRole('button', { name: 'Audio and subtitles' }).click();
    await expect(page.locator('.tracks-panel .track-name', { hasText: 'Harbor.WEB' })).toHaveCount(2);
    await leave();
    // The other episode keeps what the show had: nothing.
    await play(2);
    await expect(page.locator('video')).toHaveCount(1);
    await page.waitForTimeout(300);
    await expect(caption).toHaveText('');
    await leave();
    // A file added without a connection is on at once, after a reload, and after it reached the server.
    await offline(true); await reload(); await openShow();
    await play(1);
    await page.getByRole('button', { name: 'Audio and subtitles' }).click();
    const chooser = page.getByRole('dialog', { name: 'Add subtitles' });
    await page.getByRole('button', { name: 'Load subtitle file…' }).click();
    await chooser.locator('input[type=file]').setInputFiles({ name: 'Mine.srt', mimeType: 'text/plain', buffer: Buffer.from('1\n00:00:00,000 --> 00:00:30,000\nMy line\n') });
    await chooser.getByRole('button', { name: 'Add subtitles' }).click();
    await expect(caption).toHaveText('My line');
    await leave(); await reload(); await openShow();
    await play(1);
    await expect(caption).toHaveText('My line');
    await leave();
    await offline(false); await reload();
    await expect.poll(() => page.evaluate(async () => Object.values((await (await fetch('/api/library')).json()).preferences.tracks || {}).flatMap(t => Object.values(t.added || {}))[0] > 0), { timeout: 15000 }).toBe(true);
    await openShow(); await play(1);
    await expect(caption).toHaveText('My line');
    await leave();
    // Turned off without a connection: still off after reconnecting, and the server knows it.
    await offline(true); await reload(); await openShow();
    await play(1);
    await expect(caption).toHaveText('My line');
    await page.getByRole('button', { name: 'Audio and subtitles' }).click();
    await page.locator('.tracks-panel').getByRole('button', { name: /^Off/ }).click();
    await expect(caption).toHaveText('');
    await leave();
    await offline(false); await reload(); await openShow();
    await play(1);
    await expect(page.locator('video')).toHaveCount(1);
    await page.waitForTimeout(300);
    await expect(caption).toHaveText('');
    expect(await page.evaluate(async () => Object.values((await (await fetch('/api/library')).json()).preferences.tracks).map(track => [track.off, track.added]))).toEqual([[true, undefined]]);
  } finally {
    await context?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});
