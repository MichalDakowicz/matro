const { test, expect, chromium, _electron: electron } = require('@playwright/test');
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

test('web picture-in-picture can return to inline playback and hides without API support', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'web-pip-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  await fs.copyFile(f.mkv, path.join(media, 'Northbound.mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    const user = await app.createUser('head', 'fixture-web-pip', 'admin');
    await library.addFolder(media);
    const id = db.prepare('SELECT id FROM items').get().id;
    const saved = () => JSON.parse(db.prepare('SELECT data FROM user_state WHERE user_id = ?').get(user)?.data || '{}').progress?.[id]?.position || 0;
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}` };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await browser.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].show(); });
    await page.setViewportSize({ width: 375, height: 800 });
    await page.getByLabel('Username', { exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('fixture-web-pip');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.evaluate(() => window.matroTheme.set('light'));
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    const pip = page.locator('[data-action="picture-in-picture"]'), video = page.locator('video');
    await expect.poll(() => video.evaluate(v => v.videoWidth)).toBeGreaterThan(0);
    if (await page.evaluate(() => document.pictureInPictureEnabled && typeof HTMLVideoElement.prototype.requestPictureInPicture === 'function')) {
      const before = saved();
      await pip.press('Enter');
      await expect(pip).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(saved, { timeout: 11000 }).toBeGreaterThan(before + 1);
      await page.evaluate(() => document.exitPictureInPicture());
      await expect(pip).toHaveAttribute('aria-pressed', 'false');
      await expect(video).toBeVisible();
    }
    await video.evaluate(v => {
      Object.defineProperty(document, 'pictureInPictureEnabled', { configurable: true, value: false });
      v.dispatchEvent(new Event('resize'));
    });
    await expect(pip).toBeHidden();
  } finally {
    await browser?.close();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});


test('the invite QR carries the fragment link and both link forms open the join form', async () => {
  const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'matro-invite-ui-'));
  const { app, server, db } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} }, movieRequests: { env: {} } });
  let browser;
  try {
    await app.createUser('head', 'invite-ui-password', 'admin');
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: base };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('invite-ui-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Profile: head' }).click();
    await page.getByRole('button', { name: /^People and invites/ }).click();
    await page.getByRole('button', { name: 'Create invite code' }).click();
    const dialog = page.getByRole('dialog', { name: 'Invite code' });
    const code = (await dialog.locator('.web-code').textContent()).trim();
    await expect(dialog.locator('.qr-block')).toHaveAttribute('data-link', `${base}/#/join/${code}`);
    await page.evaluate(() => fetch('/api/logout', { method: 'POST', headers: { 'x-matro': '1' } }));
    for (const url of [`${base}/#/join/${code}`, `${base}/?invite=${code}`]) {
      await page.goto(url); await page.reload();
      await expect(page.getByLabel('Invite code')).toHaveValue(code);
    }
  } finally {
    await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('a failed browser logout survives reload and a replacement account gets a fresh recovery scope', async () => {
  const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'matro-logout-ui-'));
  const { app, server, db } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} }, movieRequests: { env: {} } });
  let browser;
  try {
    const viewer = await app.createUser('viewer', 'logout-ui-password', 'viewer');
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: base };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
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
    await browser?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('receiver shows local title, artwork and plot without TMDB', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'local-art-'));
  const media = path.join(root, 'Movies', 'Home Film');
  await fs.mkdir(media, { recursive: true });
  await fs.copyFile(f.mkv, path.join(media, 'Home Film.mkv'));
  const poster = path.join(media, 'poster.jpg');
  await run(ffmpeg, ['-y', '-i', f.mkv, '-frames:v', '1', poster]);
  await fs.copyFile(poster, path.join(media, 'fanart.jpg'));
  const nfo = path.join(media, 'movie.nfo');
  await fs.writeFile(nfo, '<movie><title>Family Film</title><year>2024</year><plot>A local synopsis.</plot></movie>');
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: { MATRO_METADATA: 'off' } } });
  let browser;
  try {
    await app.createUser('head', 'local-art-test-pass', 'admin');
    await library.addFolder(path.dirname(media));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}` };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await browser.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].show(); });
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('local-art-test-pass');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.locator('.dock [data-tab="movie"]').click();
    await expect(page.getByRole('heading', { name: 'Movies', level: 1, exact: true })).toBeVisible();
    await page.evaluate(() => window.matroTheme.set('dark'));
    await page.setViewportSize({ width: 1280, height: 800 });
    const card = page.getByRole('button', { name: /^Open Family Film/ });
    await expect.poll(() => card.locator('img').evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
    await card.press('Enter');
    const heading = page.getByRole('dialog', { name: 'Family Film' }).getByRole('heading', { name: 'Family Film', exact: true });
    await expect(heading).toBeVisible();
    await expect(page.getByText('A local synopsis.')).toBeVisible();
    const backdrop = page.locator('.detail-hero img');
    await expect.poll(() => backdrop.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
    await page.evaluate(() => window.matroTheme.set('light'));
    await page.setViewportSize({ width: 390, height: 800 });
    await expect(heading).toBeVisible();
  } finally {
    await browser?.close();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

// Points along the sign-in wall's edges and corners, at several points of its loop, must land on a poster column, never on an empty corner.
const wallHoles = page => page.evaluate(() => {
  const box = document.querySelector('.signin-wall').getBoundingClientRect(), holes = [];
  for (const fraction of [0, .25, .5, .75, .999]) {
    for (const animation of document.getAnimations()) animation.currentTime = animation.effect.getTiming().duration * fraction;
    for (const [fx, fy] of [[0, 0], [1, 0], [0, 1], [1, 1], [.5, 0], [.5, 1], [0, .5], [1, .5]]) {
      const x = box.left + 2 + fx * (box.width - 4), y = box.top + 2 + fy * (box.height - 4);
      // Nudge sideways past the narrow gap between two columns.
      const covered = [0, 4, -4, 8, -8, 12, -12, 16, -16, 20, -20].some(dx => document.elementsFromPoint(Math.min(Math.max(x + dx, box.left + 1), box.right - 1), y).some(el => el.closest('.signin-poster, .signin-track')));
      if (!covered) holes.push([fraction, fx, fy]);
    }
  }
  for (const animation of document.getAnimations()) animation.play();
  return holes;
});

test('the sign-in page shows the library wall from the server and still signs in', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'signin-wall-'));
  const names = ['Harbour Lights', 'Paper Moons', 'The Long Thaw', 'Quiet Engines', 'Salt Road', 'Glasshouse'];
  for (const [index, name] of names.entries()) {
    const media = path.join(root, 'Movies', name);
    await fs.mkdir(media, { recursive: true });
    await fs.copyFile(f.mkv, path.join(media, `${name}.mkv`));
    await run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=0x${(0x305070 + index * 0x201008).toString(16)}:s=500x750`, '-frames:v', '1', path.join(media, 'poster.jpg')]);
    await fs.writeFile(path.join(media, 'movie.nfo'), `<movie><title>${name}</title><year>${2010 + index}</year><plot>A synopsis for ${name}.</plot><tmdbid>${9100 + index}</tmdbid></movie>`);
  }
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: { MATRO_METADATA: 'off' } } });
  let browser;
  try {
    await app.createUser('head', 'signin-wall-pass', 'admin');
    await library.addFolder(path.join(root, 'Movies'));
    await expect.poll(async () => { await app.signinCatalogue.rebuild(); return (await app.signinCatalogue.list()).length; }, { timeout: 30000 }).toBe(names.length);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}` };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await browser.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].show(); });
    await page.setViewportSize({ width: 1440, height: 900 });
    const wall = page.locator('.signin-wall');
    await expect(wall).toHaveAttribute('aria-hidden', 'true');
    await expect.poll(() => wall.locator('img').evaluateAll(images => images.filter(img => img.naturalWidth > 0).length)).toBeGreaterThan(names.length);
    expect(await wallHoles(page)).toEqual([]);
    // Every column drifts the same way, at its own slow pace.
    expect(new Set(await wall.locator('.signin-track').evaluateAll(tracks => tracks.map(track => getComputedStyle(track).animationDirection)))).toEqual(new Set(['normal']));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    // Pointing at a poster pauses the wall and names the title beside it.
    await page.screenshot({ path: path.join(f.dir, 'signin-wall-dark.png') });
    const spot = await page.evaluate(() => {
      for (let x = innerWidth * .6; x < innerWidth - 20; x += 23) for (let y = 120; y < innerHeight - 120; y += 31) {
        if (document.elementFromPoint(x, y)?.closest('.signin-poster')) return { x, y };
      }
      return null;
    });
    expect(spot).not.toBeNull();
    await page.mouse.move(spot.x, spot.y);
    await expect(wall).toHaveClass(/paused/);
    const detail = page.locator('.signin-detail');
    await expect(detail).toBeVisible();
    await expect(detail.locator('h2')).toHaveText(new RegExp(`^(${names.join('|')})$`));
    await expect(detail.locator('.signin-meta')).toContainText(/^Movie · 20\d\d/);
    // The card links to TMDB and stays open while the pointer moves from the poster into it.
    const tmdbLink = detail.locator('a.signin-link');
    await expect(tmdbLink).toHaveAttribute('href', /^https:\/\/www\.themoviedb\.org\/movie\/91\d\d$/);
    await expect(tmdbLink).toHaveAttribute('target', '_blank');
    await expect(tmdbLink).toHaveAttribute('rel', 'noopener noreferrer');
    const card = await detail.boundingBox();
    const hoveredTitle = await detail.locator('h2').textContent();
    for (let step = 1; step <= 20; step++) {
      await page.mouse.move(spot.x + (card.x + card.width / 2 - spot.x) * step / 20, spot.y + (card.y + card.height / 2 - spot.y) * step / 20);
      await page.waitForTimeout(30);
      await expect(detail.locator('h2')).toHaveText(hoveredTitle);
    }
    await page.waitForTimeout(500);
    await expect(detail).toBeVisible();
    await expect(wall).toHaveClass(/paused/);
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();
    await page.mouse.move(spot.x, spot.y);
    await expect(detail).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect(detail).toBeHidden();
    await page.mouse.move(spot.x + 1, spot.y);
    await expect(detail).toBeVisible();
    await page.mouse.move(40, 760);
    await expect(detail).toBeHidden();
    await expect(wall).not.toHaveClass(/paused/);
    // Keyboard and touch users stop the wall with the pause control, which sits outside the hidden wall.
    const hold = page.getByRole('button', { name: 'Pause posters', exact: true });
    for (let i = 0; i < 8 && !await hold.evaluate(button => button === document.activeElement); i++) await page.keyboard.press('Tab');
    await expect(hold).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(wall).toHaveClass(/held/);
    expect(await wall.locator('.signin-track').first().evaluate(track => getComputedStyle(track).animationPlayState)).toBe('paused');
    await expect(hold.or(page.getByRole('button', { name: 'Play posters', exact: true }))).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await page.getByRole('button', { name: 'Play posters', exact: true }).press('Enter');
    await expect(wall).not.toHaveClass(/held/);
    const browse = page.getByRole('button', { name: 'Browse posters', exact: true });
    await expect(browse).toHaveCSS('clip-path', 'inset(50%)');
    await page.keyboard.press('Tab');
    await expect(browse).toBeFocused();
    await expect(browse).toHaveCSS('clip-path', 'none');
    await expect(browse).toBeVisible();
    await page.keyboard.press('Enter');
    const firstTitle = await detail.locator('h2').textContent();
    await expect(browse).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('region', { name: firstTitle })).toBeVisible();
    await expect(page.getByRole('status')).toHaveText(firstTitle);
    await page.keyboard.press('Enter');
    await expect(detail.locator('h2')).not.toHaveText(firstTitle);
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Open on TMDB' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(browse).toBeFocused();
    await expect(browse).toHaveAttribute('aria-expanded', 'false');
    await expect(detail).toBeHidden();
    await page.evaluate(() => window.matroTheme.set('light'));
    await page.setViewportSize({ width: 390, height: 800 });
    await expect(wall).toBeVisible();
    await page.screenshot({ path: path.join(f.dir, 'signin-wall-light-narrow.png') });
    expect(await wallHoles(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await browse.press('Enter');
    await expect(detail).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();
    // A landscape phone: no band, and the page scrolls so both forms can be finished.
    await page.setViewportSize({ width: 667, height: 375 });
    await expect(wall).toBeHidden();
    const reachable = async locator => {
      await locator.scrollIntoViewIfNeeded();
      const box = await locator.boundingBox();
      return box.y >= 0 && box.y + box.height <= 375;
    };
    await page.getByRole('button', { name: 'Have an invite code?', exact: true }).click();
    expect(await reachable(page.getByRole('button', { name: 'Create account', exact: true }))).toBe(true);
    await page.getByRole('button', { name: 'Already have an account? Sign in', exact: true }).click();
    expect(await reachable(page.getByRole('button', { name: 'Sign in', exact: true }))).toBe(true);
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('signin-wall-pass');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.locator('.dock')).toBeVisible();
    await expect(wall).toHaveCount(0);
  } finally {
    await browser?.close();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('starting a movie download beside a request marks the request handled', async () => {
  const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'matro-request-download-'));
  const media = path.join(root, 'media'), hash = 'c'.repeat(40), added = [];
  await fs.mkdir(path.join(media, 'Movies'), { recursive: true }); await fs.mkdir(path.join(media, 'Shows'));
  // qBittorrent stand-in: signs in, takes the magnet and lists nothing yet.
  const qbit = require('node:http').createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const route = req.url.split('?')[0];
    if (route.endsWith('/auth/login')) { res.setHeader('Set-Cookie', 'SID=fixture; path=/'); return res.end('Ok.'); }
    if (route.endsWith('/app/version')) return res.end('v5.1.4');
    if (route.endsWith('/torrents/add')) { added.push(new URLSearchParams(raw).get('urls')); return res.end('Ok.'); }
    res.setHeader('Content-Type', 'application/json'); res.end('[]');
  });
  await new Promise(resolve => qbit.listen(0, '127.0.0.1', resolve));
  const qbitUrl = `http://127.0.0.1:${qbit.address().port}`;
  const { app, server, db, library } = createApp({
    dataDir: path.join(root, 'data'), tmdb: { env: {} }, movieRequests: { env: {} },
    downloads: { catalog: 'https://catalog.example/', imdb: false, hostConfig: { url: qbitUrl, movieRoot: path.join(media, 'Movies'), showRoot: path.join(media, 'Shows') },
      fetch: async (url, init) => {
        if (String(url).startsWith(qbitUrl)) return fetch(url, init);
        if (new URL(url).pathname !== '/list_movies.json') return Response.json([]);
        return Response.json({ status: 'ok', data: { movie_count: 1, movies: [{ id: 1, title: 'Wanted Film', year: 2024, torrents: [{ hash, quality: '1080p', seeds: 9 }] }] } });
      } },
  });
  let browser;
  try {
    await app.createUser('head', 'request-download-test', 'admin');
    const viewer = await app.createUser('viewer', 'request-download-test', 'viewer');
    await library.addFolder(media);
    await app.downloads.configure({ username: 'fixture', password: 'fixture', seeding: 'no' });
    app.movieRequests.submit({ id: viewer }, { title: 'Wanted Film', year: 2024 });
    app.movieRequests.submit({ id: viewer }, { title: 'Another Show', kind: 'series' });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: base };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('request-download-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Movie requests', exact: true }).click();
    await page.getByRole('button', { name: 'Search releases for Wanted Film (2024)' }).click();
    await page.locator('.download-movie').click();
    await page.getByRole('button', { name: 'Download to the server', exact: true }).click();
    await expect.poll(() => added.length).toBe(1);
    expect(added[0]).toContain(hash);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Search releases for Wanted Film (2024)' })).toHaveCount(0);
    await expect(page.getByText('Wanted Film (2024) marked handled.', { exact: true })).toBeVisible();
    expect(app.movieRequests.list({ role: 'admin' }).handled.map(row => row.title)).toEqual(['Wanted Film']);
    // A series request stays open: only the head account decides when a whole series is done.
    await expect(page.getByRole('button', { name: 'Search releases for Another Show' })).toBeVisible();
  } finally {
    await browser?.close();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    qbit.closeAllConnections(); await new Promise(resolve => qbit.close(resolve));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('viewers request a movie and the owner searches for a release without starting a transfer', async () => {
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
  let browser;
  try {
    await app.createUser('head', 'local-recovery-test', 'admin');
    const viewer = await app.createUser('viewer', 'local-recovery-test', 'viewer');
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: base };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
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
    await page.getByRole('button', { name: 'Downloads', exact: true }).click();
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
    await browser?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('an open web library picks up a catalog change without a reload', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'live-catalog-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  await fs.copyFile(f.mkv, path.join(media, 'Northbound.mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    await app.createUser('head', 'local-catalog-test', 'admin'); await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}` };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await browser.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].show(); });
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('local-catalog-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.locator('.dock [data-tab="movie"]').click();
    await expect(page.getByRole('heading', { name: 'Movies', level: 1, exact: true })).toBeVisible();
    const northbound = page.getByRole('button', { name: 'Open Northbound', exact: true });
    await northbound.focus();
    await expect(northbound).toBeFocused();
    const newTitle = page.getByRole('button', { name: 'Open New Arrival', exact: true });
    await expect(newTitle).toHaveCount(0);
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    await fs.copyFile(f.mkv, path.join(media, 'New Arrival.mkv'));
    await expect(newTitle).toBeVisible({ timeout: 25000 });
    await expect(northbound).toBeFocused();
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);

    await page.getByRole('button', { name: 'Profile: head' }).press('Enter');
    await page.getByRole('button', { name: /^Folders/ }).press('Enter');
    const note = page.getByText(/uploaded subtitles are kept/);
    await page.evaluate(() => window.matroTheme.set('dark'));
    await expect(note).toBeVisible();
    await page.setViewportSize({ width: 390, height: 800 });
    await page.evaluate(() => window.matroTheme.set('light'));
    await expect(note).toBeVisible();
    await fs.rename(media, path.join(root, 'disconnected'));
    await fs.mkdir(media);
    await page.getByRole('button', { name: 'Rescan folders', exact: true }).press('Enter');
    await expect(page.locator('#toast')).toContainText('No media files were found. Existing titles were kept.');
    await expect(page.locator('.source-count')).toHaveText('2 items');
    const status = page.locator('.sources [data-library-scan-status], main [data-library-scan-status]').last();
    await expect(status).toContainText('1 folder had an error');
    const revision = library.state.revision;
    await fs.rmdir(media);
    await fs.rename(path.join(root, 'disconnected'), media);
    await library.rescanAll();
    expect(library.state.revision).toBe(revision);
    await expect(status).not.toContainText('folder had an error', { timeout: 12000 });
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);

    await page.setViewportSize({ width: 375, height: 800 });
    await page.evaluate(() => window.matroTheme.set('light'));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const featured = page.locator('.show-title');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Matro, back to landing', exact: true }).click();
    await expect(featured).toHaveText(/^(Northbound|New Arrival)$/);
    const start = await featured.textContent(), other = start === 'Northbound' ? 'New Arrival' : 'Northbound';
    await page.locator('#reel').press('ArrowLeft');
    await expect(featured).toHaveText(other);
    await page.reload();
    await expect(featured).toHaveText(other);
  } finally {
    await browser?.close();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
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
    await expect.poll(async () => (await local())?.position || 0).toBeGreaterThan(3);
    await expect.poll(() => saved()?.position || 0).toBeGreaterThan(3);
    // Neither pausing nor seeking has occurred. Now lose the server and let playback advance.
    let blocked = true;
    const handle = server.listeners('request')[0]; server.removeListener('request', handle);
    server.on('request', (req, res) => {
      if (blocked && req.method === 'PUT' && req.url === '/api/state') { req.resume(); res.writeHead(503).end('{}'); }
      else handle(req, res);
    });
    const before = (await local()).position;
    await expect.poll(async () => (await local())?.position || 0).toBeGreaterThan(before + 2);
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

for (const kind of ['movie', 'episode']) test(`leaving playback keeps the latest saved ${kind} position`, async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'passive-exit-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  await fs.copyFile(f.mkv, path.join(media, kind === 'movie' ? 'Northbound.mkv' : 'Northbound.S01E01.mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser, releaseStop;
  try {
    const userId = await app.createUser('head', 'passive-exit-test', 'admin');
    await library.addFolder(media);
    const id = db.prepare('SELECT id FROM items LIMIT 1').get().id;
    const saved = () => JSON.parse(db.prepare('SELECT data FROM user_state WHERE user_id = ?').get(userId)?.data || '{}').progress?.[id]?.position || 0;
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}`, MATRO_METADATA: 'off' }; delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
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
    await expect.poll(saved, { timeout: 10000 }).toBeGreaterThan(clickedPosition + 2);
    const before = saved();
    const stop = new Promise(resolve => { releaseStop = resolve; });
    await page.route('**/api/playback/stop', async route => { await stop; await route.continue(); });
    await page.locator('video').evaluate(v => v.addEventListener('emptied', () => { v.dataset.reset = 'true'; }, { once: true }));
    await page.keyboard.press('Escape');
    // Keep the player mounted after load() reset the decoder and delivered its
    // pause/timeupdate events, as happens on a slow connection to the server.
    await expect(page.locator('video')).toHaveAttribute('data-reset', 'true');
    const displayedTime = await page.locator('#position').textContent();
    expect(Number(displayedTime.split(':').at(-1))).toBeGreaterThanOrEqual(Math.floor(before));
    releaseStop();
    await expect(page.locator('video')).toHaveCount(0);
    expect(saved()).toBeGreaterThanOrEqual(before);
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await expect(page.locator('.detail-actions').getByRole('button', { name: /^Resume / })).toBeVisible();
  } finally {
    releaseStop?.(); await browser?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('the latest playback selection wins and a stale receiver cannot write into a new account', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'watch-sync-'));
  const media = path.join(root, 'media', 'SyncShow');
  await fs.mkdir(media, { recursive: true });
  for (const [ep, name] of [['S01E01', 'Alpha'], ['S01E02', 'Beta'], ['S01E03', 'Gamma']]) {
    await fs.copyFile(f.mkv, path.join(media, `SyncShow.${ep}.${name}.mkv`));
  }
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    const head = await app.createUser('head', 'watch-sync-test', 'admin');
    const viewer = await app.createUser('viewer', 'watch-sync-test', 'viewer');
    await library.addFolder(path.join(root, 'media'));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: base, MATRO_METADATA: 'off' };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await browser.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].show(); });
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

    const switched = browser.waitForEvent('window');
    await browser.evaluate(async ({ BrowserWindow }, url) => {
      const next = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
      await next.loadURL(url);
    }, base + '/api/status');
    const other = await switched;
    const changed = await other.evaluate(async () => {
      const headers = { 'x-matro': '1', 'content-type': 'application/json' };
      await fetch('/api/logout', { method: 'POST', headers });
      return (await fetch('/api/login', { method: 'POST', headers, body: JSON.stringify({ username: 'viewer', password: 'watch-sync-test' }) })).ok;
    });
    expect(changed).toBe(true);
    const rejected = page.waitForResponse(res => res.url().endsWith('/api/state') && res.status() === 409 && res.request().headers()['x-matro-account'] === String(head)
      && res.request().postDataJSON()?.preferences?.volume === .1);
    await page.evaluate(() => { void window.matro.savePreferences({ volume: .1 }).catch(() => {}); });
    await rejected;
    await expect(page.getByRole('button', { name: 'Profile: viewer' })).toBeVisible();
    expect(db.prepare('SELECT data FROM user_state WHERE user_id = ?').get(viewer)).toBeUndefined();
  } finally {
    await browser?.close(); app.scanner.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('Vite production UI signs in, plays through the HTTP adapter and saves progress', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'web-ui-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  await fs.copyFile(f.mkv, path.join(media, 'Northbound.mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    await app.createUser('head', 'native-and-web-test', 'admin');
    await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}`, MATRO_METADATA: 'off' }; delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow(), errors = [];
    await browser.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].show(); });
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
    await browser?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('web marks a season watched with one server request and keeps it after a reload', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'web-mark-'));
  const media = path.join(root, 'media', 'Batchweb'); await fs.mkdir(media, { recursive: true });
  for (const name of ['Batchweb.S01E01.One.mkv', 'Batchweb.S01E02.Two.mkv']) await fs.copyFile(f.mkv, path.join(media, name));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    await app.createUser('head', 'native-and-web-test', 'admin');
    await library.addFolder(path.join(root, 'media'));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}`, MATRO_METADATA: 'off' }; delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow(), batches = [];
    page.on('request', request => { if (request.method() === 'PATCH' && request.url().endsWith('/api/progress')) batches.push(request.postData()); });
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('native-and-web-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    const seasonMark = page.locator('[data-mark-season="1"]');
    await page.getByRole('button', { name: 'Open Batchweb', exact: true }).click();
    await seasonMark.click();
    await expect(page.getByText('Marked 2 episodes watched.')).toBeVisible();
    expect(batches).toHaveLength(1);
    await page.reload();
    await page.getByRole('button', { name: 'Open Batchweb', exact: true }).click();
    await expect(seasonMark).toContainText('Mark season unwatched');
    // A failed request changes nothing on the page.
    await page.route('**/api/progress', route => route.abort());
    await seasonMark.click();
    await expect(seasonMark).toContainText('Mark season unwatched');
  } finally {
    await browser?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('web shows a show folder such as Director\'s Cut as its own season tab with its own marks and Up next run', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'web-folder-group-'));
  const show = path.join(root, 'media', 'Groupweb');
  await fs.mkdir(path.join(show, 'Season 1'), { recursive: true }); await fs.mkdir(path.join(show, "Director's Cut"));
  for (const name of ['Groupweb.S01E01.One.mkv', 'Groupweb.S01E02.Two.mkv']) await fs.copyFile(f.mkv, path.join(show, 'Season 1', name));
  await fs.copyFile(f.mkv, path.join(show, "Director's Cut", 'Groupweb.S01E01.One.mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    await app.createUser('head', 'folder-group-test', 'admin');
    await library.addFolder(path.join(root, 'media'));
    const cut = db.prepare('SELECT id FROM active_items WHERE season_group IS NOT NULL').get();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}`, MATRO_METADATA: 'off' }; delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('folder-group-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Open Groupweb', exact: true }).click();
    const tabs = page.getByRole('tablist', { name: 'Seasons' }).getByRole('tab');
    await expect(tabs).toHaveText(['Season 10/2', "Director's Cut0/1"]);
    await tabs.nth(1).focus();
    await page.keyboard.press('Enter');
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
    const panel = page.locator(`[data-season-panel="Director's Cut"]`);
    await expect(panel.locator('.season-heading')).toHaveText("Director's Cut · 1 episode · 0 watched");
    const seasonMark = panel.locator('[data-mark-season]');
    await expect(seasonMark).toHaveAttribute('data-mark-season', "Director's Cut");
    await seasonMark.click();
    await expect(page.getByText('Marked as watched.')).toBeVisible();
    await expect(seasonMark).toContainText('Mark season unwatched');
    await tabs.first().click();
    await expect(page.locator('[data-season-panel="1"] [data-mark-season]')).toContainText('Mark season watched');
    await tabs.nth(1).click();
    await panel.locator(`[data-play="${cut.id}"]`).click();
    await expect(page.getByRole('button', { name: 'Next episode', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Previous episode', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Up next', exact: true }).click();
    await expect(page.locator('#queue .queue-row')).toHaveCount(0);
  } finally {
    await browser?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('the profile page opens the watch history of the signed-in account', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'web-history-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  await fs.copyFile(f.mkv, path.join(media, 'Northbound.mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    await app.createUser('head', 'native-and-web-test', 'admin');
    await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}`, MATRO_METADATA: 'off' }; delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('native-and-web-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).waitFor();
    await page.evaluate(async () => {
      const { items } = await (await fetch('/api/library')).json();
      await fetch('/api/state', { method: 'PUT', headers: { 'x-matro': '1', 'content-type': 'application/json' }, body: JSON.stringify({ progress: { [items[0].id]: { position: 4, duration: 12, completed: false, updated: Date.now() } } }) });
    });
    await page.reload();
    for (const [width, height, theme] of [[1280, 840, 'dark'], [390, 844, 'light']]) {
      await browser.evaluate(({ BrowserWindow }, [width, height]) => {
        const win = BrowserWindow.getAllWindows()[0];
        win.setMinimumSize(300, 300); win.setContentSize(width, height);
      }, [width, height]);
      await page.evaluate(mode => window.matroTheme.set(mode), theme);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const settings = page.getByRole('dialog', { name: 'Profile and settings' });
      await expect(settings).toBeHidden();
      await page.getByRole('button', { name: 'Profile: head' }).press('Enter');
      await settings.getByRole('button', { name: /^Watch history/ }).press('Enter');
      const dialog = page.getByRole('dialog', { name: 'Watch history' });
      await expect(dialog.getByRole('button', { name: 'Last 7 days' })).toHaveAttribute('aria-pressed', 'true');
      await expect(dialog.getByRole('heading', { name: 'Watch history', level: 1 })).toBeVisible();
      await expect(dialog.getByRole('heading', { name: 'Today', level: 2 })).toBeVisible();
      await expect(dialog).toContainText('Northbound');
      await expect(dialog).toContainText('Stopped at 0:04 of 0:12');
      await expect(dialog.getByText('1 item played', { exact: true })).toBeVisible();
      // The page fits the window: no sideways scroll at the narrow width.
      expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      const period = dialog.getByRole('button', { name: 'Last 30 days' });
      await period.press('Enter');
      await expect(period).toBeFocused();
      await expect(period).toHaveAttribute('aria-pressed', 'true');
      await expect(dialog.getByRole('button', { name: 'Last 7 days' })).toHaveAttribute('aria-pressed', 'false');
      // Esc closes the history only; a second one closes Settings. Both iterations start from the home page.
      await dialog.getByRole('button', { name: 'Last 7 days' }).click();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(settings).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(settings).toBeHidden();
    }
  } finally {
    await browser?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('the dock stays visible, clickable and clear of the back arrow on every page that has one', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'web-dock-back-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  await fs.copyFile(f.mkv, path.join(media, 'Northbound.mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    await app.createUser('head', 'dock-back-test', 'admin');
    await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}`, MATRO_METADATA: 'off' }; delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('dock-back-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).waitFor();
    // The dock's Search button is visible, takes a click at its centre (nothing sits over it), and clears the page's back arrow.
    const clear = backSelector => expect.poll(() => page.evaluate(sel => {
      const rect = node => node.getBoundingClientRect();
      const back = rect(document.querySelector(sel)), dock = rect(document.querySelector('.dock')), item = rect(document.querySelector('.dock-item[data-tab="search"]'));
      const hit = document.elementFromPoint(item.x + item.width / 2, item.y + item.height / 2);
      const apart = back.right <= dock.left + 1 || back.left >= dock.right - 1 || back.bottom <= dock.top + 1 || back.top >= dock.bottom - 1;
      // On a phone the dock keeps its centred bottom row; wide, it sits right of the back arrow.
      const centred = innerWidth > 720 || Math.abs(dock.left + dock.width / 2 - innerWidth / 2) <= 2;
      return apart && centred && !!hit?.closest('.dock-item[data-tab="search"]') && dock.right <= innerWidth && item.width > 0;
    }, backSelector)).toBe(true);
    for (const [width, height, theme] of [[1280, 840, 'dark'], [390, 844, 'light']]) {
      await browser.evaluate(({ BrowserWindow }, [w, h]) => { const win = BrowserWindow.getAllWindows()[0]; win.setMinimumSize(300, 300); win.setContentSize(w, h); }, [width, height]);
      await page.evaluate(mode => window.matroTheme.set(mode), theme);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      // Settings, then Watch history over it: the dock rides above both and answers the keyboard.
      await page.getByRole('button', { name: 'Profile: head' }).press('Enter');
      const settings = page.getByRole('dialog', { name: 'Profile and settings' });
      await expect(settings).toBeVisible();
      await clear('.set-layer .web-back');
      await settings.getByRole('button', { name: /^Watch history/ }).press('Enter');
      const history = page.getByRole('dialog', { name: 'Watch history' });
      await expect(history).toBeVisible();
      await clear('.hist-layer .web-back');
      await page.locator('.dock-item[data-tab="search"]').focus();
      await page.keyboard.press('Enter');
      await expect(history).toBeHidden(); await expect(settings).toBeHidden();
      await expect(page.locator('.dock-item[data-tab="search"]')).toHaveAttribute('aria-current', 'page');
      // Focus lands on the destination: the search field here, and the selected dock item for an ordinary tab.
      await expect(page.locator('#search')).toBeFocused();
      await page.evaluate(() => window.matroSettings.open());
      await expect(settings).toBeVisible();
      await page.locator('.dock-item[data-tab="movie"]').focus();
      await page.keyboard.press('Enter');
      await expect(settings).toBeHidden();
      await expect(page.locator('.dock-item[data-tab="movie"]')).toBeFocused();
      // Search from Settings, then Back, then Forward: Search ends up focused once the layer has gone.
      await page.evaluate(() => window.matroSettings.open());
      await expect(settings).toBeVisible();
      await page.locator('.dock-item[data-tab="search"]').click();
      await expect(settings).toBeHidden();
      await expect(page.locator('.dock-item[data-tab="search"]')).toHaveAttribute('aria-current', 'page');
      await expect(page.locator('#search')).toBeFocused();
      await page.goBack();
      await expect(settings).toBeVisible();
      await page.goForward();
      await expect(settings).toBeHidden();
      await expect(page.locator('#search')).toBeFocused();
      await page.locator('.dock-item[data-tab="search"]').click();
      await expect(page.locator('.dock-item[data-tab="search"]')).not.toHaveAttribute('aria-current', 'page');
      // A title page, the reference, passes the same check. On a phone its dock is hidden by design, so only the wide window is asked.
      if (width > 720) {
        await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
        await clear('.dock-back');
        // A background redraw of the title page while Settings is up must not leave the new page reachable behind it.
        await page.evaluate(() => { window.matroSettings.open(); window.__title = document.querySelector('#detail-overlay'); });
        await expect(settings).toBeVisible();
        // A new file makes the next library check redraw the page behind Settings.
        await fs.copyFile(f.mkv, path.join(media, 'Southbound.mkv')); await library.rescanAll();
        await expect.poll(() => page.evaluate(() => { const now = document.querySelector('#detail-overlay'); return [now !== window.__title, now.inert].join(); }), { timeout: 20000 }).toBe('true,true');
        await page.keyboard.press('Escape');
        await expect(settings).toBeHidden();
        await expect.poll(() => page.evaluate(() => document.querySelector('#detail-overlay').inert)).toBe(false);
        // Esc on the title closes the title and does not bring back the Settings page that was already closed.
        await page.keyboard.press('Escape');
        await expect(page.locator('#detail-overlay')).toHaveCount(0);
        await page.waitForTimeout(500);
        await expect(settings).toBeHidden();
        await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
        // Leave through the dock, twice: the first click opens Search over the title, the second returns home.
        await page.locator('.dock-item[data-tab="search"]').click();
        await expect(page.locator('#detail-overlay')).toHaveCount(0);
        await page.locator('.dock-item[data-tab="search"]').click();
        await expect(page.locator('.dock-item[data-tab="search"]')).not.toHaveAttribute('aria-current', 'page');
      }
    }
  } finally {
    await browser?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('the settings page keeps its column and title whatever the search finds, and "/" focuses without typing', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'web-settings-search-'));
  const { app, server, db } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    await app.createUser('head', 'native-and-web-test', 'admin');
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}`, MATRO_METADATA: 'off' }; delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('native-and-web-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    for (const [width, height, theme] of [[1280, 840, 'dark'], [390, 844, 'light']]) {
      await browser.evaluate(({ BrowserWindow }, [width, height]) => {
        const win = BrowserWindow.getAllWindows()[0];
        win.setMinimumSize(300, 300); win.setContentSize(width, height);
      }, [width, height]);
      await page.evaluate(mode => window.matroTheme.set(mode), theme);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.getByRole('button', { name: 'Profile: head' }).press('Enter');
      const settings = page.getByRole('dialog', { name: 'Profile and settings' }), search = settings.getByRole('searchbox', { name: 'Search settings' });
      const title = settings.getByRole('heading', { name: 'Settings', level: 1 });
      const box = async locator => locator.evaluate(node => { const r = node.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; });
      const column = settings.locator('.set-page'), searchPill = settings.locator('.set-search');
      await expect(title).toBeVisible();
      const [normal, titleBox, pill] = [await box(column), await box(title), await box(searchPill)];
      // "/" focuses the search and leaves it empty; typing "/" in the field still types it.
      await page.keyboard.press('/');
      await expect(search).toBeFocused();
      await expect(search).toHaveValue('');
      await page.keyboard.press('/');
      await expect(search).toHaveValue('/');
      for (const query of ['zzqx', 'theme', '', 'zzqx']) {
        await search.fill(query);
        expect(Math.abs((await box(column))[0] - normal[0])).toBeLessThanOrEqual(16); // a scrollbar may come and go
        expect(await box(title)).toEqual(titleBox);
        expect(Math.abs((await box(searchPill))[0] - pill[0])).toBeLessThanOrEqual(16);
      }
      await search.fill('');
      await page.keyboard.press('Escape');
      await expect(settings).toBeHidden();
    }
  } finally {
    await browser?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('offline with nothing saved shows the saved empty state instead of the welcome', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'offline-empty-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  await fs.copyFile(f.mkv, path.join(media, 'Northbound.mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  const respond = server.listeners('request')[0];
  let disconnected = false, browser;
  server.removeListener('request', respond);
  server.on('request', (req, res) => {
    if (disconnected) req.socket.destroy();
    // The save never finishes, so this device knows the account but holds no playable copy.
    else if (/\/offline(\/file)?$/.test(new URL(req.url, 'http://localhost').pathname)) res.writeHead(503).end();
    else void respond(req, res);
  });
  try {
    await app.createUser('head', 'offline-empty-test', 'admin'); await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_METADATA: 'off',
      MATRO_SERVER_URL: `http://127.0.0.1:${server.address().port}` }; delete env.ELECTRON_RUN_AS_NODE;
    const options = { args: [path.resolve(__dirname, '..')], env };
    browser = await electron.launch(options);
    let page = await browser.firstWindow();
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('offline-empty-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Save offline', exact: true }).click();
    await page.getByRole('dialog', { name: 'Save offline' }).getByRole('button', { name: 'Start download' }).click();
    // Wait for the device to hold the unfinished record before cutting the connection.
    await expect.poll(() => page.evaluate(async () => {
      for (const { name } of await indexedDB.databases()) {
        const db = await new Promise(resolve => { indexedDB.open(name).onsuccess = event => resolve(event.target.result); });
        const keys = [];
        for (const store of db.objectStoreNames) await new Promise(resolve => {
          const request = db.transaction(store).objectStore(store).getAllKeys();
          request.onsuccess = () => { keys.push(...request.result.map(String)); resolve(); };
        });
        db.close();
        if (keys.some(key => key.includes(':meta:'))) return true;
      }
      return false;
    })).toBe(true);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await browser.close(); browser = null;

    disconnected = true;
    browser = await electron.launch(options);
    page = await browser.firstWindow();
    await expect(page.getByRole('button', { name: 'Offline · showing saved titles · Reconnect' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Nothing saved yet.' })).toBeVisible();
    await expect(page.getByText('Choose Save offline on a movie or episode to watch it without a connection.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add folder' })).toHaveCount(0);
    await page.locator('.dock [data-tab="movie"]').click();
    await expect(page.getByRole('heading', { name: 'Nothing saved yet.' })).toBeVisible();
  } finally {
    await browser?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('a receiver plays saved media during an outage and syncs offline changes after reconnecting', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'offline-ui-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  await fs.copyFile(f.mkv, path.join(media, 'Northbound.mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  const respond = server.listeners('request')[0];
  let disconnected = false, hangPlayback = false, rejectedUploads = 0, browser;
  const blocked = [];
  server.removeListener('request', respond);
  server.on('request', (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (disconnected) { req.socket.destroy(); return; }
    if (hangPlayback && /\/(?:info|state|stop)$/.test(url.pathname)) { blocked.push(url.pathname); return; }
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
    const options = { args: [path.resolve(__dirname, '..')], env };
    browser = await electron.launch(options);
    let page = await browser.firstWindow();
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
    hangPlayback = true;
    await page.locator('.detail-actions').getByRole('button', { name: /^(Play now|Resume .+)$/ }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.2);
    expect(await page.locator('video').evaluate(v => v.src.startsWith('blob:'))).toBe(true);
    expect(blocked.some(url => url.endsWith('/info'))).toBe(false);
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
    await browser.close(); browser = null;

    hangPlayback = false; disconnected = true;
    browser = await electron.launch(options);
    page = await browser.firstWindow();
    await expect(page.getByRole('button', { name: 'Offline · showing saved titles · Reconnect' })).toBeVisible();
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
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
    await page.waitForTimeout(450); // a Back right after leaving the player is ignored
    await page.getByRole('button', { name: 'Close details' }).click();
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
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

test('direct-play resume survives leaving before metadata arrives and resumes at the saved position', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'resume-ui-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  await run(ffmpeg, ['-y', '-v', 'error', '-i', f.mkv, '-map', '0:v:0', '-map', '0:a:0', '-c', 'copy', '-movflags', '+faststart', path.join(media, 'Northbound.mp4')]);
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    await app.createUser('head', 'resume-position-test', 'admin'); await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}`, MATRO_METADATA: 'off' }; delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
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
    await browser?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});


test('receiver saves manual episode sections, maps the season and removes markers persistently', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'markers-ui-')), media = path.join(root, 'media');
  await fs.mkdir(media);
  for (const name of ['North.S01E01', 'North.S01E02', 'North.S02E01', 'South.S01E01']) await fs.copyFile(f.mkv, path.join(media, name + '.mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    const userId = await app.createUser('head', 'manual-markers-test', 'admin'); await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}` }; delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow(), errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('manual-markers-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Open North', exact: true }).click();
    await playAndPauseAfterAdvance(page);
    await expect(page.locator('video')).toHaveAttribute('data-buffer-complete', 'true');
    await page.getByRole('button', { name: 'Skip segment settings' }).click();
    const seek = async at => { await page.locator('#seek').evaluate((el, at) => { el.value = String(at); el.dispatchEvent(new Event('change', { bubbles: true })); }, at); await expect(page.locator('#position')).toHaveText(`0:0${at}`); };
    await seek(1); await page.getByRole('button', { name: 'Mark intro start', exact: true }).click();
    await seek(3); await page.getByRole('button', { name: 'Save end here', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Remove intro marker', exact: true })).toHaveCount(1);
    await page.getByRole('button', { name: 'Apply manual marks to this season', exact: true }).click();
    const catalog = db.prepare('SELECT id, group_title, season, episode FROM items').all();
    const saved = () => JSON.parse(db.prepare('SELECT data FROM user_state WHERE user_id = ?').get(userId).data).markers;
    const season = catalog.filter(i => i.group_title === 'North' && i.season === 1);
    const first = season.find(i => i.episode === 1);
    await expect.poll(() => season.every(i => saved()[i.id]?.some(m => m.type === 'intro' && m.start === 1 && m.end === 3))).toBe(true);
    for (const item of catalog.filter(i => !season.includes(i))) expect(saved()[item.id]?.length || 0).toBe(0);
    await page.getByRole('button', { name: 'Close skip segments' }).click();
    await seek(2); await expect(page.locator('#skip-segment')).toBeVisible();
    await page.locator('#skip-segment').click(); await expect(page.locator('#position')).toHaveText('0:03');
    await page.getByRole('button', { name: 'Skip segment settings' }).click();
    const autoSkip = page.getByLabel('Auto-skip intros and recaps');
    await expect(autoSkip).not.toBeChecked();
    await autoSkip.check();
    await expect.poll(() => JSON.parse(db.prepare('SELECT data FROM user_state WHERE user_id = ?').get(userId).data).preferences.autoSkip).toBe(true);
    // Keep play intent on and sample the real media clock as soon as it reaches the marker.
    const playUntil = time => page.locator('video').evaluate((v, time) => new Promise((resolve, reject) => {
      const sample = () => {
        if (v.currentTime < time) return;
        v.removeEventListener('timeupdate', sample);
        v.pause();
        resolve(v.currentTime);
      };
      v.addEventListener('timeupdate', sample);
      v.play().catch(reject);
    }), time);
    await seek(2);
    expect(await playUntil(2.2)).toBeLessThan(3);
    await expect(page.locator('#skip-segment')).toBeVisible();
    await seek(0);
    expect(await playUntil(1.2)).toBeGreaterThanOrEqual(3);
    await expect(page.locator('#skip-segment')).toBeHidden();
    await seek(0);
    expect(await playUntil(1.2)).toBeLessThan(3);
    const removal = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/segments/remove'));
    await page.getByRole('button', { name: 'Remove intro marker', exact: true }).click();
    const removed = await removal;
    expect(new URL(removed.url()).pathname).toBe(`/api/items/${first.id}/segments/remove`);
    expect(removed.ok()).toBe(true);
    await expect(page.getByRole('button', { name: 'Remove intro marker', exact: true })).toHaveCount(0);
    await expect.poll(() => saved()[first.id]?.length).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser?.close(); app.scanner.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('on a phone the show page keeps every action labelled and reachable, with menus that work from the keyboard', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'phone-actions-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  for (const name of ['Lighthouse Keepers S01E01 Arrival.mkv', 'Lighthouse Keepers S01E02 The Long Night.mkv']) await fs.copyFile(f.mkv, path.join(media, name));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    await app.createUser('head', 'phone-actions-test', 'admin'); await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}`, MATRO_METADATA: 'off' };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await page.setViewportSize({ width: 375, height: 800 });
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('phone-actions-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Open Lighthouse Keepers', exact: true }).click();
    const box = async locator => locator.evaluate(el => { const r = el.getBoundingClientRect(); return { width: r.width, height: r.height }; });
    // Episode names drop the show name and the S01E01 code, which the row already shows.
    await expect(page.locator('.episode-text strong', { hasText: /^Arrival$/ })).toBeVisible();
    const save = page.getByRole('button', { name: 'More save options', exact: true });
    const season = page.getByRole('menuitem', { name: /^Save season 1 offline/ });
    await expect(page.locator('.episodes-actions').getByRole('button', { name: 'Save episode offline', exact: true })).toBeVisible();
    await expect(season).toBeHidden();
    expect((await box(save)).height).toBeGreaterThanOrEqual(44);
    await save.focus(); await page.keyboard.press('ArrowDown');
    await expect(season).toBeFocused();
    await expect(season).toContainText('2 episodes · saved two at a time');
    await page.keyboard.press('Escape');
    await expect(season).toBeHidden();
    await expect(save).toBeFocused();
    await expect(page.locator('.title-mark-menu')).toHaveCount(0);
    await expect(page.locator('.detail-actions').getByRole('button', { name: /Mark (un)?watched|Mark complete/ })).toHaveCount(0);
    await expect(page.locator('[data-mark-season="1"]')).toBeVisible();
    // No per-episode menu, "mark earlier" or watched toggle, and no Play on device on a show.
    await expect(page.locator('.episode-menu, [data-mark-before], .episode-entry [data-complete], [data-remote-title]')).toHaveCount(0);
    await page.setViewportSize({ width: 1200, height: 800 });
    // Episodes sit flat on the page: actions above the list, no panel behind them, one hairline border per episode.
    const style = (selector, props) => page.locator(selector).first().evaluate((el, props) => { const c = getComputedStyle(el); return props.map(p => c[p]); }, props);
    expect(await style('.episodes', ['backgroundColor', 'borderTopWidth'])).toEqual(['rgba(0, 0, 0, 0)', '0px']);
    expect(await style('.episode-entry', ['backgroundColor', 'borderTopWidth'])).toEqual(['rgba(0, 0, 0, 0)', '1px']);
    expect(await page.locator('.episodes-actions').evaluate(el => el.getBoundingClientRect().bottom <= document.querySelector('.episode-entry').getBoundingClientRect().top)).toBe(true);
    await expect(page.locator('.episode-still .episode-code').first()).toBeVisible();
    await expect(page.locator('.episode-text').first()).not.toContainText('S01E');
    await expect(page.locator('.dock [data-tab="queue"]')).toHaveCount(0);
    await expect(page.locator('[data-enqueue], [data-enqueue-show], [data-action="title-lists"]')).toHaveCount(0);
    await page.locator('.detail-actions').getByRole('button', { name: 'Play now', exact: true }).click();
    await page.getByRole('button', { name: 'Up next', exact: true }).click();
    const panel = page.locator('#queue');
    await expect(panel.locator('h2')).toHaveText('Up next');
    await expect(panel.locator('.queue-row')).toHaveCount(1);
    await expect(panel.locator('.queue-row')).toContainText('The Long Night');
    await expect(panel.locator('[data-remove-queue]')).toHaveCount(0);
  } finally {
    await browser?.close();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('smart offline settings and batch controls work from the keyboard and survive a reload', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'smart-saves-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  for (const episode of [1, 2, 3]) await fs.copyFile(f.mkv, path.join(media, `Lighthouse Keepers S01E0${episode}.mkv`));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    await app.createUser('head', 'smart-saves-test', 'admin'); await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}` };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow(), preparing = new Set();
    await page.route('**/api/items/*/offline', route => {
      preparing.add(route.request().url());
      return route.fulfill({ json: { state: 'preparing', progress: .2 } });
    });
    await page.setViewportSize({ width: 1280, height: 840 });
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('smart-saves-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Open Lighthouse Keepers' }).press('Enter');
    await page.evaluate(() => window.matroTheme.set('dark'));
    await page.getByRole('button', { name: 'More save options', exact: true }).press('Enter');
    await page.getByRole('menuitem', { name: 'Keep next episodes saved', exact: true }).press('Enter');
    const smart = page.getByRole('dialog', { name: 'Keep next episodes saved' });
    const keep = dropdown(smart.locator('select'));
    await keep.trigger.focus(); await page.keyboard.press('Enter'); await page.keyboard.press('3'); await page.keyboard.press('Enter');
    await smart.getByRole('checkbox', { name: 'Remove watched episodes' }).press('Space');
    await smart.getByRole('button', { name: 'Save settings' }).press('Enter');
    await expect.poll(() => preparing.size).toBe(2);
    await page.keyboard.press('Escape');
    const saved = page.locator('#saved-downloads');
    const openSaved = async () => {
      await page.getByRole('button', { name: 'Downloads', exact: true }).press('Enter');
      await expect(saved.getByText('Keep next 3 unwatched · Removes watched episodes')).toBeVisible();
    };
    await openSaved();
    await dropdown(saved.locator('select').first()).pick('5 GB');
    await saved.getByRole('button', { name: /^Pause batch/ }).press('Enter');
    await expect(saved.getByText('3 paused')).toBeVisible();
    await expect(saved.getByRole('button', { name: /^Resume batch/ })).toBeFocused();
    await page.reload();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Profile: head' }).waitFor();
    await page.evaluate(() => window.matroTheme.set('light'));
    // A reload keeps the open tab, so the Downloads page is already showing.
    await expect(saved.getByText('Keep next 3 unwatched · Removes watched episodes')).toBeVisible();
    await expect(saved.locator('select').first()).toHaveValue('1');
    expect(await saved.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(saved.getByText('3 paused')).toBeVisible();
    await saved.getByRole('button', { name: /^Resume batch/ }).press('Enter');
    await expect(saved.getByText('3 saving or waiting')).toBeVisible();
    await expect(page.locator('.web-badge')).toHaveText('3');
    await saved.getByRole('button', { name: /^Cancel batch/ }).press('Enter');
    const stopping = page.getByRole('dialog', { name: 'Cancel this batch?' });
    await expect(stopping.getByRole('button', { name: 'Keep going' })).toBeFocused();
    await stopping.getByRole('button', { name: 'Cancel batch', exact: true }).press('Enter');
    await expect(saved.getByRole('button', { name: /^Cancel batch/ })).toHaveCount(0);
    await expect(saved.getByText('0 saved · 0 B on this device')).toBeVisible();
    await page.locator('.brand[data-tab="home"]').press('Enter');
    await page.getByRole('button', { name: 'Open Lighthouse Keepers' }).press('Enter');
    await page.getByRole('button', { name: 'More save options', exact: true }).press('Enter');
    await page.getByRole('menuitem', { name: 'Keep next episodes saved', exact: true }).press('Enter');
    await expect(keep.select).toHaveValue('3');
    expect(await smart.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await keep.pick('Off');
    await smart.getByRole('button', { name: 'Save settings' }).press('Enter');
    await expect(page.getByRole('button', { name: 'More save options', exact: true })).toBeFocused();
  } finally {
    await browser?.close(); app.scanner.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('movie editions share a TMDB match and default to the unlabelled file', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'editions-'));
  const media = path.join(root, 'media'), folder = path.join(media, 'Twin Cuts (2021)'); await fs.mkdir(folder, { recursive: true });
  await fs.copyFile(f.mkv, path.join(folder, 'Twin Cuts (2021).mkv'));
  await fs.copyFile(f.mkv, path.join(folder, "Twin Cuts (2021) Director's Cut.mkv"));
  const fetchImpl = async raw => {
    const url = new URL(raw);
    if (url.hostname === 'image.tmdb.org') return new Response(Uint8Array.of(255, 216, 255, 217));
    const match = { id: 123, title: 'Matched Film', release_date: '2021-01-01', poster_path: '/matched.jpg' };
    if (url.pathname === '/3/search/movie') return Response.json({ results: [match] });
    if (url.pathname === '/3/movie/123') return Response.json(match);
    return new Response(null, { status: 404 });
  };
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: { TMDB_API_KEY: 'test-key' }, fetchImpl } });
  let browser;
  try {
    await app.createUser('head', 'editions-test-pass', 'admin'); await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}` };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await browser.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].show(); });
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('editions-test-pass');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.locator('.dock [data-tab="movie"]').click();
    await expect(page.getByRole('button', { name: /^Open Twin Cuts/ })).toHaveCount(1);
    await page.getByRole('button', { name: /^Open Twin Cuts/ }).click();
    const rows = page.locator('.edition-row');
    await expect(rows).toHaveCount(2);
    const theatrical = db.prepare('SELECT id, edition_group FROM active_items WHERE edition_label = ?').get('Twin Cuts (2021)');
    const cut = db.prepare('SELECT id FROM active_items WHERE edition_label = ?').get("Director's Cut");
    await expect(rows.first()).toHaveAttribute('data-play', theatrical.id);
    await expect(rows.last()).toHaveAttribute('data-play', cut.id);
    await expect(page.locator('#detail-overlay .split-main')).toHaveAttribute('data-play', theatrical.id);
    await page.getByRole('button', { name: 'Fix metadata' }).click();
    const assigned = page.waitForRequest(request => new URL(request.url()).pathname === '/api/admin/metadata/assign');
    await page.getByRole('button', { name: /Matched Film/ }).click();
    expect((await assigned).postDataJSON()).toEqual({ key: theatrical.edition_group, tmdbId: 123 });
    await expect(page.getByRole('heading', { name: 'Matched Film' })).toBeVisible();
    await expect(page.locator('.detail-poster img')).toHaveAttribute('src', /movie-123-poster\.jpg$/);
    await page.keyboard.press('Escape');
    const card = page.getByRole('button', { name: /^Open Matched Film/ });
    await expect(card.locator('img')).toHaveAttribute('src', /movie-123-poster\.jpg$/);
    await card.click();
    await expect(page.getByRole('button', { name: /Find better quality/ })).toHaveCount(0);
    for (const [theme, width] of [['dark', 1280], ['light', 390]]) {
      await page.evaluate(name => window.matroTheme.set(name), theme);
      await page.setViewportSize({ width, height: 800 });
      await expect(rows.first()).toBeVisible();
    }
    const [inspected] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/items/' + cut.id + '/info'),
      rows.filter({ hasText: "Director's Cut" }).press('Enter')
    ]);
    expect(inspected.ok()).toBe(true);
    // The video element exists while the stream is still starting. Verify playback and leave the player before quitting Electron.
    const player = page.locator('video');
    await expect.poll(() => player.evaluate(video => video.currentTime)).toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    await expect(card).toBeVisible();
  } finally {
    await browser?.close();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('every way out of the player lands on the title page, and one Back leaves it', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'web-return-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  for (const episode of [1, 2]) await fs.copyFile(f.mkv, path.join(media, `Northbound.S01E0${episode}.mkv`));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    await app.createUser('head', 'fixture-web-return', 'admin');
    await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}`, MATRO_METADATA: 'off' };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await page.getByLabel('Username', { exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('fixture-web-return');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    const player = page.locator('.player-layout'), details = page.locator('#detail-overlay'), resume = page.locator('.cw-row [data-play]');
    // Each round rewinds, so the short clip stays in Continue watching however often it is played.
    const playing = async () => {
      await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.5);
      await page.locator('#seek').evaluate(input => { input.value = '1'; input.dispatchEvent(new Event('change', { bubbles: true })); });
    };
    const onDetails = async () => { await expect(player).toHaveCount(0); await expect(page.locator('#detail-title')).toHaveText('Northbound'); };
    const backHome = async () => { await page.goBack(); await expect(details).toHaveCount(0); await expect(player).toHaveCount(0); await expect(resume).toBeVisible(); };

    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await playing();
    await page.keyboard.press('Escape');
    await onDetails();
    await backHome();

    const exits = [() => page.getByRole('button', { name: 'Back (Esc)' }).click(), () => page.keyboard.press('Escape'), () => page.goBack()];
    for (const exit of exits) {
      await resume.click();
      await playing();
      await exit();
      await onDetails();
      await backHome();
    }
    await resume.click();
    await playing();
    await page.getByRole('button', { name: 'Next episode', exact: true }).click();
    await expect(page.locator('.player-heading p')).toContainText('E2');
    await page.keyboard.press('Escape');
    await onDetails();
    await page.screenshot({ path: 'test-results/return-series.png' });
    await backHome();

    await resume.click();
    await playing();
    await page.reload();
    await onDetails();
    await backHome();

    // A Back that jumps past the title's entry, as Chrome's toolbar can, still shows the title, and the next one leaves it.
    await resume.click();
    await playing();
    await page.evaluate(() => history.go(-2));
    await onDetails();
    await backHome();

    // A double click on the back arrow, or Escape twice, stays on the title.
    await resume.click();
    await playing();
    const arrow = await page.getByRole('button', { name: 'Back (Esc)' }).boundingBox();
    const twice = () => page.mouse.click(arrow.x + arrow.width / 2, arrow.y + arrow.height / 2);
    await twice();
    await page.waitForTimeout(100);
    // The second click really does land on the title page's own Back.
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.dataset.action, [arrow.x + arrow.width / 2, arrow.y + arrow.height / 2])).toBe('close-detail');
    await twice();
    await onDetails();
    await backHome();
    await resume.click();
    await playing();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    await page.keyboard.press('Escape');
    await onDetails();
    await page.waitForTimeout(450);
    await page.keyboard.press('Escape');
    await expect(details).toHaveCount(0);

    // An address opened during playback has no state of ours.
    await resume.click();
    await playing();
    await page.evaluate(() => { location.hash = '#/title/movie/603'; });
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await onDetails();
    await backHome();

    // Forward into the player: Back answers while the stream is still starting.
    await resume.click();
    await playing();
    await page.goBack();
    await onDetails();
    const held = [];
    await page.route('**/api/items/*/info*', route => { held.push(route); });
    await page.goForward();
    await expect(player).toBeVisible();
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await onDetails();
    await Promise.all(held.splice(0).map(route => route.abort()));
    await page.unroute('**/api/items/*/info*');
    await backHome();

    // A save the server refuses does not keep the player open or rewrite history.
    await resume.click();
    await playing();
    await page.route('**/api/state', route => route.request().method() === 'PUT' ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"test: write failed"}' }) : route.continue());
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await onDetails();
    await backHome();
    await page.unroute('**/api/state');
  } finally {
    await browser?.close();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('TMDB collections pack into one tile that unstacks in place', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'collections-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  const films = [[1, 'Saga One', 2001, 10], [2, 'Saga Two', 2004, 10], [3, 'Harbor Lights', 2015, 0]];
  for (const [, title, year] of films) await fs.copyFile(f.mkv, path.join(media, `${title} (${year}).mkv`));
  const body = ([id, title, year, collection]) => ({ id, title, release_date: `${year}-01-01`, genres: [{ name: id === 3 ? 'Drama' : 'Action' }], vote_average: 7, vote_count: 10,
    belongs_to_collection: collection ? { id: collection, name: 'Saga Collection' } : null });
  const fetchImpl = async raw => {
    const url = new URL(raw);
    if (url.pathname === '/3/search/movie') return Response.json({ results: films.filter(film => film[1] === url.searchParams.get('query')).map(body) });
    const id = Number(url.pathname.match(/^\/3\/movie\/(\d+)$/)?.[1]);
    return id ? Response.json(body(films.find(film => film[0] === id))) : new Response(null, { status: 404 });
  };
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: { TMDB_API_KEY: 'test-key' }, fetchImpl } });
  let browser;
  try {
    await app.createUser('head', 'collections-pass', 'admin'); await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}` };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await browser.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].show(); });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('collections-pass');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.locator('.dock [data-tab="movie"]').click();
    const tile = page.getByRole('button', { name: 'Open Saga Collection, 2 films', exact: true });
    await expect(tile).toBeVisible({ timeout: 20000 });
    await expect(page.locator('.grid .card-name')).toHaveText(['Harbor Lights', 'Saga Collection']);
    // Filters run before packing: one matching member shows as a plain poster.
    await dropdown(page.locator('select[data-browse-option="sort"]')).pickValue('year');
    await expect(page.locator('.grid .card-name')).toHaveText(['Harbor Lights', 'Saga Collection']);
    await page.getByRole('button', { name: 'Watched', exact: true }).click();
    await expect(page.locator('.grid')).toHaveCount(0);
    await page.getByRole('button', { name: 'All', exact: true }).click();
    for (const [theme, width] of [['dark', 1280], ['light', 390]]) {
      await page.evaluate(name => window.matroTheme.set(name), theme);
      await page.setViewportSize({ width, height: 800 });
      await expect(page.locator('.browse-bar')).toBeVisible();
      expect(await page.evaluate(() => [...document.querySelectorAll('.browse-bar > *, .browse-selects > *')].every(node => node.getBoundingClientRect().right <= innerWidth))).toBe(true);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    // Unstack in place: the films stand where the stack was, a dashed card folds them back, focus follows the keyboard.
    const names = page.locator('.grid .card-name'), fold = page.getByRole('button', { name: 'Fold back Saga Collection' });
    await expect(tile).toHaveAttribute('aria-expanded', 'false');
    await tile.focus();
    await page.keyboard.press('Enter');
    // Sorted by year, newest first, the films inside still run oldest first.
    await expect(names).toHaveText(['Harbor Lights', 'Saga Collection', 'Saga One', 'Saga Two']);
    for (const width of [1280, 390]) { await page.setViewportSize({ width, height: 800 }); await page.screenshot({ path: `test-results/collection-years-${width}.png` }); }
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(fold).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('heading', { name: 'Movies', level: 1 })).toBeVisible();
    await expect(page.locator('.grid [data-pack]').first()).toBeFocused();
    await expect(page.locator('.status-badge')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(tile).toBeFocused();
    await expect(names).toHaveText(['Harbor Lights', 'Saga Collection']);
    // After the mouse: no focus ring on the stack that comes back, and Back folds it.
    await tile.click();
    await expect(fold).toBeVisible();
    await page.goBack();
    await expect(names).toHaveText(['Harbor Lights', 'Saga Collection']);
    await tile.click();
    await fold.click();
    await expect(tile).toBeFocused();
    expect(await tile.evaluate(node => node.matches(':focus-visible'))).toBe(false);
    // Hiding every member but one folds the open collection by itself.
    await tile.click();
    await page.getByRole('button', { name: 'Watched', exact: true }).click();
    await expect(page.locator('.grid')).toHaveCount(0);
    await page.getByRole('button', { name: 'All', exact: true }).click();
    await expect(names).toHaveText(['Harbor Lights', 'Saga Collection']);
    // Selecting Movies again lands on home, where the stack sits in the Movies grid and the heading carries the count.
    const dockMovies = page.locator('.dock [data-tab="movie"]');
    await dockMovies.click();
    await expect(page.getByRole('heading', { name: 'Movies', level: 2 })).toBeVisible();
    await expect(page.locator('.section-heading', { hasText: 'Movies' }).locator('.section-count [aria-hidden]')).toHaveText('3');
    await expect(page.getByText('See all')).toHaveCount(0);
    await expect(page.locator('.section .card-name', { hasText: 'Saga One' })).toHaveCount(0);
    await page.locator('.section .collection-card').click();
    await expect(page.locator('.section .card-name', { hasText: 'Saga One' })).toHaveCount(1);
    await page.getByRole('heading', { name: 'Movies', level: 2 }).getByRole('button').click();
    await expect(page.getByRole('heading', { name: 'Movies', level: 1 })).toBeVisible();
  } finally {
    await browser?.close();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('subtitles found on the details page are there when the title plays', async () => {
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
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} }, subtitleSearch: { fetch: provider, appKey: 'test-key' } });
  let browser;
  try {
    await app.createUser('head', 'native-and-web-test', 'admin');
    await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch();
    const page = await browser.newPage();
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
    await page.waitForTimeout(1000);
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
      await page.waitForTimeout(1000);
      await expect(page.locator('video')).toHaveCount(0);
    }
    await page.goBack();
    await expect(page.locator('#detail-overlay')).toHaveCount(0);
  } finally {
    await browser?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('the head account sets and removes a show prelude on web while viewers only see the prelude', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'web-preludes-'));
  const media = path.join(root, 'media'), showDir = path.join(media, 'Shows', 'Northbound'), soloDir = path.join(media, 'Shows', 'Solo');
  await fs.mkdir(showDir, { recursive: true });
  await fs.mkdir(soloDir, { recursive: true });
  await fs.copyFile(f.mkv, path.join(showDir, 'Northbound.S01E01.mkv'));
  await fs.copyFile(f.mkv, path.join(showDir, 'Northbound.S01E02.mkv'));
  await fs.copyFile(f.mkv, path.join(soloDir, 'Solo.S01E01.mkv'));
  await fs.copyFile(f.mkv, path.join(media, 'Prologue Clip.mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} }, movieRequests: { env: {} } });
  let browser;
  try {
    await app.createUser('head', 'web-prelude-admin', 'admin');
    await app.createUser('viewer', 'web-prelude-viewer', 'viewer');
    await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: base, MATRO_METADATA: 'off' };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    const signIn = async (user, password) => {
      await page.getByRole('textbox', { name: 'Username', exact: true }).fill(user);
      const pw = page.getByLabel('Password', { exact: true });
      await pw.fill(password);
      await pw.press('Enter');
      await expect(page.getByRole('button', { name: `Profile: ${user}` })).toBeVisible();
    };

    await page.setViewportSize({ width: 375, height: 800 });
    await signIn('head', 'web-prelude-admin');
    await page.evaluate(() => window.matroTheme.set('light'));
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Add prelude…', exact: true })).toBeVisible();

    // Failed save surfaces an error without adding a prelude; another show's sole episode is not offered.
    await page.route('**/api/admin/shows/*/prelude', route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Server busy.' }) }));
    await page.getByRole('button', { name: 'Add prelude…', exact: true }).click();
    const filter = page.getByLabel('Filter videos');
    await expect(filter).toBeFocused();
    const picker = page.getByRole('dialog', { name: 'Choose a prelude for Northbound' });
    await expect(picker.getByRole('button', { name: /Solo/ })).toHaveCount(0);
    await filter.fill('Prologue');
    await picker.getByRole('button', { name: /Prologue Clip/ }).press('Enter');
    await expect(page.locator('#toast')).toContainText('Server busy.');
    await expect(page.locator('.episode-code').first()).toHaveText('S1 E1');
    await page.unroute('**/api/admin/shows/*/prelude');

    // Picking a prelude works at desktop width in dark theme too, persists across reload, and plays first.
    await page.setViewportSize({ width: 1200, height: 850 });
    await page.evaluate(() => window.matroTheme.set('dark'));
    await page.getByRole('button', { name: 'Add prelude…', exact: true }).click();
    await page.getByLabel('Filter videos').fill('Prologue');
    await page.getByRole('dialog', { name: 'Choose a prelude for Northbound' }).getByRole('button', { name: /Prologue Clip/ }).press('Enter');
    await expect(page.locator('.episode-code').first()).toHaveText('Prelude');
    await expect(page.getByRole('button', { name: 'Change prelude…', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove prelude', exact: true })).toBeVisible();

    await page.reload();
    await expect(page.getByRole('button', { name: 'Open Prologue Clip', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await expect(page.locator('.episode-code').first()).toHaveText('Prelude');
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await expect(page.locator('.player-heading p')).toHaveText('Northbound · Prelude');
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await page.waitForTimeout(450); // a Back right after leaving the player is ignored
    await page.getByRole('button', { name: 'Close details' }).click();

    // Sign out and sign in as a viewer: sees the prelude, never sees prelude management buttons (with or without a prelude).
    await page.getByRole('button', { name: 'Profile: head' }).click();
    await signOut(page);
    await signIn('viewer', 'web-prelude-viewer');
    await page.getByRole('button', { name: 'Open Solo', exact: true }).click();
    await expect(page.locator('[data-action="pick-prelude"], [data-action="clear-prelude"]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Close details' }).click();
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await expect(page.locator('.episode-code').first()).toHaveText('Prelude');
    await expect(page.locator('[data-action="pick-prelude"], [data-action="clear-prelude"]')).toHaveCount(0);

    // Sign back in as head and remove the prelude.
    await page.getByRole('button', { name: 'Close details' }).click();
    await page.getByRole('button', { name: 'Profile: viewer' }).click();
    await signOut(page);
    await signIn('head', 'web-prelude-admin');
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Remove prelude', exact: true }).click();
    await expect(page.locator('.episode-code').first()).toHaveText('S1 E1');
    await expect(page.getByRole('button', { name: 'Add prelude…', exact: true })).toBeVisible();
  } finally {
    await browser?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('web at phone size: status taps leave Up next alone, the player Back is reachable and error buttons stay in view', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'web-status-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  await fs.copyFile(f.mkv, path.join(media, 'Northbound.S01E01.mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    await app.createUser('head', 'fixture-web-status', 'admin');
    await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}`, MATRO_METADATA: 'off' };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await page.setViewportSize({ width: 375, height: 800 });
    await page.getByLabel('Username', { exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('fixture-web-status');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    const open = async () => {
      await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
      await page.locator('#detail-overlay .detail-actions .pill.primary').click();
    };
    const gone = () => expect(page.locator('.player-layout')).toHaveCount(0);

    // The receiver's drag strip must not lie over the player's Back.
    await open();
    const video = page.locator('video');
    await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(.2);
    await expect(page.locator('#duration')).toBeVisible();
    await expect(page.locator('#remaining')).toBeHidden();
    // A touch that wakes the controls and is cancelled must not swallow the next mouse click.
    const box = await video.boundingBox(), middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const cdp = await page.context().newCDPSession(page);
    await page.locator('.stage').evaluate(stage => stage.classList.add('idle'));
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [middle] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await page.mouse.click(middle.x, middle.y);
    await expect.poll(() => video.evaluate(v => v.paused)).toBe(true);
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await gone();

    // With the queue open, a tap on the loading pill is the pill's own.
    const info = '**/api/items/*/info*', held = [], queued = /with-queue/;
    let failing = false;
    await page.route(info, route => failing ? route.abort() : held.push(route));
    await page.reload();
    await open();
    await expect(page.locator('.stage-loading')).toBeVisible();
    await page.locator('[data-action="queue"]').click();
    await expect(page.locator('.player-layout')).toHaveClass(queued);
    // Sideways the sheet docks at the right, leaving part of the pill to tap.
    await page.setViewportSize({ width: 700, height: 375 });
    await page.locator('.stage-loading [role=status]').click();
    await expect(page.locator('.player-layout')).toHaveClass(queued);
    // A tall phone's sheet would cover the error card, so an error closes it.
    await page.setViewportSize({ width: 375, height: 800 });
    failing = true;
    await Promise.all(held.splice(0).map(route => route.abort()));
    await expect(page.locator('.stage-card')).toBeVisible();
    await expect(page.locator('.player-layout')).not.toHaveClass(queued);
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await gone();
    await page.unroute(info);

    // Phone turned sideways, with details far longer than the card.
    await page.route(info, route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'TypeError: ' + 'the probe stopped early. '.repeat(80) }) }));
    await page.reload();
    await open();
    await page.setViewportSize({ width: 812, height: 375 });
    await page.getByRole('button', { name: 'Show details' }).click();
    const card = await page.locator('.stage-card').boundingBox();
    for (const name of ['Try again', 'Back']) {
      const button = await page.getByRole('button', { name, exact: true }).boundingBox();
      expect(button.y).toBeGreaterThanOrEqual(card.y);
      expect(button.y + button.height).toBeLessThanOrEqual(card.y + card.height);
    }
    expect(card.y + card.height).toBeLessThanOrEqual(375);
    expect(await page.locator('.stage-details').evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  } finally {
    await browser?.close();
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

test('an added subtitle stays with its episode, the one added last plays, and it survives going offline', async () => {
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
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} }, subtitleSearch: { fetch: provider, appKey: 'test-key' } });
  let browser;
  try {
    await app.createUser('head', 'native-and-web-test', 'admin');
    await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch();
    const page = await browser.newPage();
    const caption = page.locator('#subtitle-caption');
    const openShow = () => page.getByRole('button', { name: 'Open Harbor', exact: true }).click();
    const play = n => page.locator('#detail-overlay .episode-row').nth(n - 1).click();
    const leave = async () => { await page.goBack(); await expect(page.locator('video')).toHaveCount(0); };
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
    await page.waitForTimeout(1000);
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
  } finally {
    await browser?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
