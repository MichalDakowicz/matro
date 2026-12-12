// Mnemo link, ratings and What to watch in the web UI, run in the desktop receiver with a mocked Mnemo, TMDB and Ollama.
const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { createApp } = require('../packages/core/server');

const PASSWORD = 'correct horse battery';
const shots = process.env.MATRO_SHOTS;
const shot = async (page, name) => { if (shots) { await fs.mkdir(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`) }); } };
const LONG = 'In deep space the crew of a commercial towing vessel answers a distress call from a moon nobody has charted. What they bring back aboard is patient, adaptable and far better at surviving than they are, and the ship\'s own protocols turn out to be written for someone else\'s benefit. Cut off from home, with a corporation that regards them as expendable, they have to decide how much of the mission is worth finishing. Part haunted house, part workplace drama, it keeps asking what the crew owes one another when nobody is coming to help.';
const ROWS = [
  { id: 'matrix', title: 'The Matrix', tmdbId: 603, editionGroup: 'matrix-editions' },
  { id: 'matrix-alt', title: 'The Matrix', tmdbId: 603, editionGroup: 'matrix-editions' },
  { id: 'thrones-2', title: 'Game of Thrones', tmdbId: 1399, season: 1, episode: 2 },
  { id: 'thrones-1', title: 'Game of Thrones', tmdbId: 1399, season: 1, episode: 1 },
  { id: 'thrones-s2', title: 'Game of Thrones', tmdbId: 1399, season: 2, episode: 1 },
  { id: 'arrival', title: 'Arrival', tmdbId: 329865 },
  { id: 'arrival-copy', title: 'Arrival (copy)', tmdbId: 329865 },
  { id: 'alien', title: 'Alien', tmdbId: 348, overview: LONG },
  { id: 'primer', title: 'Primer' }
];
const recommendations = [
  { id: 335984, title: 'Blade Runner 2049', release_date: '2017-01-01' },
  { id: 157336, title: 'Interstellar', release_date: '2014-11-05' }
];

async function start({ rpc = {}, ollama = { url: '' }, who = 'head' } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-mnemo-ui-'));
  const mnemoCalls = [], searches = [], handlers = {
    link_start: () => ({ code: `ABCD-${mnemoCalls.filter(c => c.name === 'link_start').length}XYZ`, secret: 's', expires_at: new Date(Date.now() + 600_000).toISOString() }),
    link_claim: () => ({ status: 'pending' }),
    link_pull: () => ({ now: new Date().toISOString(), items: [] }),
    link_revoke: () => ({ ok: true }),
    link_set_library: body => ({ count: body.p_items.length }),
    link_push_watch: body => ({ applied: body.p_events.map(event => event.event_id), duplicate: [], unknown: [] }),
    link_push_rating: () => ({ status: 'applied' }),
    ...rpc
  };
  const { app, server, db } = createApp({
    dataDir: path.join(root, 'data'), movieRequests: { env: {} },
    mnemo: { url: 'https://mnemo.example/', anonKey: 'anon', publicUrl: 'https://matro.example', fetchImpl: async (url, init) => {
      const name = new URL(url).pathname.replace('/rest/v1/rpc/', ''), body = JSON.parse(init.body);
      mnemoCalls.push({ name, body });
      return Response.json(await handlers[name](body));
    } },
    ollama,
    tmdb: { env: { TMDB_API_KEY: 'test-key' }, fetchImpl: async url => Response.json({ results: new URL(url).pathname.endsWith('/recommendations') ? recommendations : [] }) },
    downloads: { catalog: 'https://catalog.example/', fetch: async url => {
      if (new URL(url).pathname.endsWith('/list_movies.json')) searches.push(new URL(url).searchParams.get('query_term'));
      return Response.json({ status: 'ok', data: { movie_count: 0, movies: [] } });
    } }
  });
  await app.tmdb.loaded;
  const ownerId = await app.createUser('head', PASSWORD, 'admin');
  await app.createUser('viewer', PASSWORD, 'viewer');
  const metadata = {}, media = path.join(root, 'media');
  await fs.mkdir(media);
  db.prepare('INSERT INTO folders (id, path, added) VALUES (1, ?, 1)').run(media);
  const insert = db.prepare(`INSERT INTO items (id, folder_id, path, title, group_id, group_title, kind, season, episode, size, mtime, added, edition_group)
    VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1, ?)`);
  for (const { id, title, tmdbId, season, episode, editionGroup, overview } of ROWS) {
    const kind = season === undefined ? 'movie' : 'show', group = kind === 'show' ? 'thrones' : id;
    await fs.writeFile(path.join(media, `${id}.mp4`), '');
    insert.run(id, path.join(media, `${id}.mp4`), title, group, title, kind, season ?? null, episode ?? null, editionGroup ?? null);
    if (tmdbId) metadata[kind === 'show' ? group : editionGroup || id] = { tmdbId, type: kind === 'show' ? 'tv' : 'movie', title, year: '1999', rating: 7.5, votes: 2048, overview: overview || 'A quiet fixture film.', ...(kind === 'show' ? { seasonCount: 3 } : {}) };
  }
  app.tmdb.snapshot = () => metadata;
  app.tmdb.sync = () => {};
  app.scanner.refresh = () => {};
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: base };
  delete env.ELECTRON_RUN_AS_NODE;
  const browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
  const page = await browser.firstWindow();
  await browser.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].show(); });
  await page.setViewportSize({ width: 1280, height: 860 });
  const login = async () => {
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill(who);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  };
  await login();
  await expect(page.getByRole('button', { name: /^Profile:/ })).toBeVisible();
  const api = (method, url, body) => page.evaluate(([method, url, body]) => fetch(url, { method, headers: { 'x-matro': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).then(r => r.json()), [method, url, body]);
  return {
    page, api, login, mnemoCalls, searches, handlers, base, ownerId,
    ratings: async () => (await api('GET', '/api/library')).ratings || {},
    async close() {
      await browser.close();
      server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    }
  };
}
const openProfile = page => page.getByRole('button', { name: /^Profile:/ }).click();
async function linkNow(h) {
  await h.api('POST', '/api/mnemo/link');
  h.handlers.link_claim = () => ({ status: 'linked', token: 'tok', user_id: 'mnemo-user', display_name: 'Mnemo Viewer' });
  expect((await h.api('POST', '/api/mnemo/link/poll')).status).toBe('linked');
  await h.page.reload();
}
// Escape folds an open rating drawer first and closes the page the second time.
const leave = async page => { await page.keyboard.press('Escape'); if (await page.locator('#detail-overlay').count()) await page.keyboard.press('Escape'); };
const openTitle = (page, name) => page.getByRole('button', { name: `Open ${name}`, exact: true }).first().click();
// Finishing a film changes what the server prepares; wait until the prepared picks have caught up.
const watched = async h => {
  await h.api('PUT', '/api/state', { progress: { matrix: { position: 100, duration: 100, completed: true, updated: Date.now() } } });
  await expect.poll(async () => (await h.api('POST', '/api/what-to-watch', { exclude: [] })).discover?.length, { timeout: 20000 }).toBeGreaterThan(0);
};

test('account settings link Mnemo with a code, wait for approval and unlink after confirming', async () => {
  const h = await start();
  try {
    const { page } = h;
    await openProfile(page);
    await expect(page.locator('.set-label', { hasText: /^Mnemo$/ })).toBeVisible();
    await shot(page, '01-link-unlinked');
    await page.getByRole('button', { name: 'Link Mnemo', exact: true }).click();
    await expect(page.locator('.mnemo-code')).toHaveText(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    await expect(page.getByRole('link', { name: 'Open Mnemo', exact: true })).toHaveAttribute('href', /^https:\/\/log-mnemo\.web\.app\/link\?code=ABCD-/);
    await shot(page, '02-link-code');
    h.handlers.link_claim = () => ({ status: 'linked', token: 'tok', user_id: 'mnemo-user', display_name: 'Mnemo Viewer' });
    await expect(page.getByText('Mnemo Viewer', { exact: true })).toBeVisible({ timeout: 8000 });
    await expect(page.getByText(/Not synced yet\.|Last synced/)).toBeVisible();
    await shot(page, '03-link-linked');
    await page.getByRole('button', { name: 'Unlink', exact: true }).click();
    await shot(page, '04-unlink-confirm');
    await page.getByRole('dialog', { name: 'Unlink Mnemo?' }).getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByText('Mnemo Viewer', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Unlink', exact: true }).click();
    await page.getByRole('dialog', { name: 'Unlink Mnemo?' }).getByRole('button', { name: 'Unlink', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Link Mnemo', exact: true })).toBeVisible();
    expect(h.mnemoCalls.some(call => call.name === 'link_revoke')).toBe(true);
  } finally { await h.close(); }
});

test('an expired code offers a new one and a claimed code restarts the link', async () => {
  const h = await start({ rpc: { link_claim: () => ({ status: 'expired' }) } });
  try {
    const { page } = h;
    await openProfile(page);
    await page.getByRole('button', { name: 'Link Mnemo', exact: true }).click();
    await expect(page.getByText('That code expired.')).toBeVisible({ timeout: 8000 });
    await shot(page, '05-link-expired');
    h.handlers.link_claim = () => ({ status: 'linked' });
    await page.getByRole('button', { name: 'Get a new code', exact: true }).click();
    await expect(page.getByText('That code was already used. Here is a new one.')).toBeVisible({ timeout: 8000 });
    h.handlers.link_claim = () => ({ status: 'pending' });
    await expect(page.locator('.mnemo-code')).toHaveText(/^ABCD-[0-9]XYZ$/);
    await shot(page, '06-link-restarted');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Link Mnemo', exact: true })).toBeVisible();
  } finally { await h.close(); }
});

test('ratings use Mnemo scales: overall, four categories, per season, cleared, kept on reload', async () => {
  const h = await start();
  try {
    const { page } = h;
    const field = async (key, name) => (await h.ratings())[key]?.[name] ?? 0;
    await openTitle(page, 'The Matrix');
    const box = page.locator('[data-rating-panel="movie:603"]');
    await expect(box.locator('[data-rating-summary]')).toHaveText('Not rated');
    await expect(box.locator('.rating-drawer')).toBeHidden();
    await expect(page.locator('#mnemo-link')).toBeHidden();
    await shot(page, '07-rating-closed');
    await box.getByRole('button', { name: 'Your rating for The Matrix' }).click();
    await expect(box.getByRole('button', { name: 'Your rating for The Matrix' })).toHaveAttribute('aria-expanded', 'true');
    const overall = box.getByRole('slider', { name: 'Overall, out of 5' });
    await expect(box.locator('[data-rate-field="overall"] output')).toHaveText('Not rated');
    await shot(page, '08-rating-open-empty');
    await overall.fill('3.7');
    await expect(box.locator('[data-rate-field="overall"] output')).toHaveText('3.7 / 5');
    await expect.poll(() => field('movie:603', 'overall')).toBe(3.7);
    await overall.press('ArrowRight');
    await expect.poll(() => field('movie:603', 'overall')).toBe(3.8);
    // Categories are ten half-point taps; tapping the current one clears it.
    await box.getByRole('button', { name: 'Story 5.0 of 5', exact: true }).click();
    await box.getByRole('button', { name: 'Acting 3.0 of 5', exact: true }).click();
    await expect(box.locator('[data-rate-field="story"] output')).toHaveText('5.0 / 5');
    await expect.poll(() => field('movie:603', 'story')).toBe(5);
    await expect.poll(() => field('movie:603', 'acting')).toBe(3);
    await box.getByRole('button', { name: 'Ending 2.5 of 5', exact: true }).click();
    await box.getByRole('button', { name: 'Ending 2.5 of 5', exact: true }).click();
    await expect(box.locator('[data-rate-field="ending"] output')).toHaveText('Not rated');
    await expect.poll(() => field('movie:603', 'ending')).toBe(0);
    await box.getByRole('button', { name: 'Average of categories' }).click();
    await expect(box.locator('[data-rate-field="overall"] output')).toHaveText('4.0 / 5');
    await expect.poll(() => field('movie:603', 'overall')).toBe(4);
    await expect(box.locator('[data-rating-summary]')).toHaveText('4.0 / 5');
    await shot(page, '09-rating-movie');
    await page.reload();
    await openTitle(page, 'The Matrix');
    await expect(box.locator('[data-rating-summary]')).toHaveText('4.0 / 5');
    await box.getByRole('button', { name: 'Your rating for The Matrix' }).click();
    await expect(box.getByRole('button', { name: 'Story 5.0 of 5', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(box.getByRole('button', { name: 'Acting 3.5 of 5', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await box.getByRole('button', { name: 'Clear overall' }).click();
    await expect(box.locator('[data-rate-field="overall"] output')).toHaveText('Not rated');
    await expect(box.getByRole('slider', { name: 'Overall, out of 5' })).toBeFocused();
    await expect.poll(() => field('movie:603', 'overall')).toBe(0);
    expect(await field('movie:603', 'story')).toBe(5);
    await page.keyboard.press('Escape');
    await expect(box.locator('.rating-drawer')).toBeHidden();
    await leave(page);

    await openTitle(page, 'Game of Thrones');
    const show = page.locator('[data-rating-panel="tv:1399"]');
    await show.getByRole('button', { name: 'Your rating for Game of Thrones' }).click();
    // A show rates the title overall; categories belong to a season.
    await expect(show.getByRole('button', { name: 'Story 4.0 of 5', exact: true })).toHaveCount(1);
    // TMDB says three seasons although only two are on disk; Mnemo lists all three.
    await expect(show.getByRole('button', { name: /^Season \d/ })).toHaveCount(3);
    await show.getByRole('slider', { name: 'Season 1 overall, out of 5' }).fill('4.4');
    await expect.poll(() => field('tv:1399:s1', 'overall')).toBe(4.4);
    await show.getByRole('button', { name: 'Story 4.0 of 5', exact: true }).click();
    await expect.poll(() => field('tv:1399:s1', 'story')).toBe(4);
    await expect(show.getByRole('button', { name: /^Season 1/ })).toContainText('4.4');
    await show.getByRole('button', { name: /^Season 2/ }).click();
    await show.getByRole('slider', { name: 'Season 2 overall, out of 5' }).fill('3.2');
    await expect.poll(() => field('tv:1399:s2', 'overall')).toBe(3.2);
    expect(await field('tv:1399:s1', 'story')).toBe(4);
    await show.getByRole('button', { name: 'Average of seasons' }).click();
    await expect(show.locator('[data-rate-key="tv:1399"] output')).toHaveText('3.8 / 5');
    await expect.poll(() => field('tv:1399', 'overall')).toBe(3.8);
    // Mnemo's Auto-calc rounds with toFixed: 3.0 and 3.1 average to 3.0, not 3.1.
    await show.getByRole('button', { name: /^Season 1/ }).click();
    await show.getByRole('slider', { name: 'Season 1 overall, out of 5' }).fill('3');
    await show.getByRole('button', { name: /^Season 2/ }).click();
    await show.getByRole('slider', { name: 'Season 2 overall, out of 5' }).fill('3.1');
    await expect.poll(() => field('tv:1399:s2', 'overall')).toBe(3.1);
    await show.getByRole('button', { name: 'Average of seasons' }).click();
    await expect(show.locator('[data-rate-key="tv:1399"] output')).toHaveText('3.0 / 5');
    await expect.poll(() => field('tv:1399', 'overall')).toBe(3);
    await shot(page, '10-rating-show-seasons');
    await page.keyboard.press('Escape');
    await expect(show.locator('.rating-drawer')).toBeHidden();
    await leave(page);
    await openTitle(page, 'Primer');
    await expect(page.locator('[data-rating-panel]')).toHaveCount(0);
  } finally { await h.close(); }
});

test('the Mnemo button shows only when linked and opens the title on Mnemo', async () => {
  const h = await start();
  try {
    const { page } = h;
    await openTitle(page, 'The Matrix');
    await expect(page.locator('#mnemo-link')).toBeHidden();
    await leave(page);
    await linkNow(h);
    await openTitle(page, 'The Matrix');
    const button = page.locator('#mnemo-link');
    await expect(button).toBeVisible();
    await expect(button).toHaveAccessibleName('Open in Mnemo');
    await expect(button).toHaveText('Mnemo');
    await expect(page.locator('[data-mnemo-open]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Your rating for The Matrix' }).click();
    await page.getByRole('slider', { name: 'Overall, out of 5' }).fill('4.2');
    await shot(page, '11-mnemo-button');
    await page.evaluate(() => { window.__opened = []; window.open = url => { window.__opened.push(url); return null; }; });
    await button.click();
    expect(await page.evaluate(() => window.__opened)).toEqual(['https://log-mnemo.web.app/title/movie/603']);
    await page.setViewportSize({ width: 390, height: 800 });
    await expect(button).toBeVisible();
    await button.click();
    expect(await page.evaluate(() => window.__opened.length)).toBe(2);
    await shot(page, '12-mnemo-narrow');
    expect(await page.locator('.detail-body').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await leave(page);
    await openTitle(page, 'Primer');
    await expect(page.locator('#mnemo-link')).toBeHidden();
  } finally { await h.close(); }
});

test('a Mnemo link opens the title, asks which one when several match, and says so when none do', async () => {
  const h = await start();
  try {
    const { page } = h;
    // Signed out, following a link: sign in first, and the link still opens afterwards.
    await h.api('POST', '/api/logout');
    await page.evaluate(() => { history.replaceState(null, '', '/#/title/movie/603'); location.reload(); });
    await expect(page.getByRole('textbox', { name: 'Username', exact: true })).toBeVisible({ timeout: 20000 });
    await h.login();
    await expect(page.locator('#detail-title')).toHaveText('The Matrix');
    await expect(page.getByRole('heading', { name: 'Editions' })).toBeVisible();
    expect(await page.evaluate(() => location.hash)).toBe('');
    await shot(page, '13-deep-link');
    await page.keyboard.press('Escape');
    await expect(page.locator('#detail-overlay')).toHaveCount(0);
    await page.evaluate(() => { location.hash = '#/title/tv/1399/s1'; });
    await expect(page.locator('#detail-title')).toHaveText('Game of Thrones');
    await expect(page.getByRole('tab', { name: /Season 1/ })).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Escape');
    await page.evaluate(() => { location.hash = '#/title/tv/1399/s2'; });
    await expect(page.locator('#detail-title')).toHaveText('Game of Thrones');
    await expect(page.getByRole('tab', { name: /Season 2/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tab', { name: /Season 1/ })).toHaveAttribute('aria-selected', 'false');
    await page.keyboard.press('Escape');
    await page.evaluate(() => { location.hash = '#/title/movie/329865'; });
    const choose = page.locator('#choose-dialog');
    await expect(choose.getByRole('heading', { name: 'Which one?' })).toBeVisible();
    await shot(page, '14-deep-link-choice');
    await choose.getByRole('button', { name: /Arrival \(copy\)/ }).click();
    await expect(page.locator('#detail-title')).toHaveText('Arrival (copy)');
    await page.keyboard.press('Escape');
    await page.evaluate(() => { location.hash = '#/title/movie/999999'; });
    await expect(page.locator('#toast')).toHaveText('That title is not in this library.');
    await shot(page, '15-deep-link-missing');
  } finally { await h.close(); }
});

test('What to watch shows a calm wait, then picks from the library and suggestions to search for', async () => {
  const ollama = { url: 'http://ollama.example', timeoutMs: 8000, fetchImpl: async (_url, init) => {
    await sleep(1500);
    const { format } = JSON.parse(init.body);
    const picks = format.properties.picks.items.properties.key.enum.slice(0, 3).map(key => ({ key, reason: 'Matches what you have been enjoying lately.' }));
    const discover = format.properties.discover.items.properties.key.enum.slice(0, 1).map(key => ({ key, reason: 'Close in tone to The Matrix.' }));
    return Response.json({ message: { content: JSON.stringify({ picks, discover }) } });
  } };
  const h = await start({ ollama });
  try {
    const { page } = h;
    await watched(h);
    await page.reload();
    // Prepared picks arrive at once; a slow first answer earns a calm thinking state.
    await page.route('**/api/what-to-watch', async route => { await sleep(1200); await route.continue(); }, { times: 1 });
    await page.getByRole('button', { name: 'What to watch', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'What to watch' });
    await expect(sheet.getByText('This can take around seven seconds.')).toBeVisible();
    await shot(page, '16-watch-loading-slow');
    await expect(sheet.locator('.watch-pick:not(.discover)')).toHaveCount(3);
    await expect(sheet.locator('.watch-pick.discover')).toHaveCount(1);
    await expect(sheet.getByText('Picked by simple rules')).toHaveCount(0);
    await shot(page, '17-watch-picks');
    await sheet.getByRole('button', { name: 'Search downloads for Blade Runner 2049 (2017)' }).click();
    await expect(page.locator('#torrent-query')).toHaveValue('Blade Runner 2049');
    await expect.poll(() => h.searches.length).toBeGreaterThan(0);
    expect(h.searches[0]).toBe('Blade Runner 2049');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Matro, back to landing' }).click();
    await page.getByRole('button', { name: 'What to watch', exact: true }).click();
    await sheet.locator('[data-watch-action=another]').waitFor({ timeout: 8000 });
    // Re-roll thinks again: the drums spin up from where they are, the side column slides away, and Cancel puts things back.
    await sheet.getByRole('button', { name: 'Re-roll', exact: true }).click();
    await expect(sheet.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
    await expect(sheet.locator('.watch-body')).toHaveAttribute('inert', '');
    await expect(sheet.locator('.watch-cards .watch-pick')).toHaveCount(3);
    await expect(sheet.locator('.watch-pick.discover')).toHaveCount(0);
    await shot(page, '18-watch-another-thinking');
    await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(sheet.locator('.watch-body.is-thinking')).toHaveCount(0);
    await expect(sheet.locator('.watch-pick')).toHaveCount(4);
    await sheet.getByRole('button', { name: 'Re-roll', exact: true }).click();
    await expect(sheet.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Cancel', exact: true })).toBeHidden({ timeout: 10000 });
    await expect(sheet.locator('.watch-pick, .watch-empty').first()).toBeVisible();
    await sheet.getByRole('button', { name: 'Close What to watch' }).click();
    await page.getByRole('button', { name: 'What to watch', exact: true }).click();
    await sheet.getByRole('button', { name: /^Open / }).first().click();
    await expect(page.locator('#detail-overlay')).toBeVisible();
  } finally { await h.close(); }
});

test('a first open that has to think can be cancelled and tried again', async () => {
  const ollama = { url: 'http://ollama.example', timeoutMs: 8000, fetchImpl: async () => { await sleep(2500); throw new Error('slow'); } };
  const h = await start({ ollama });
  try {
    const { page } = h;
    await page.route('**/api/what-to-watch', async route => { await sleep(2500); await route.continue(); }, { times: 1 });
    await page.getByRole('button', { name: 'What to watch', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'What to watch' });
    await expect(sheet.getByText('Looking through your library…')).toBeVisible();
    await shot(page, '16-watch-loading');
    await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(sheet.getByText('Stopped. Nothing was changed.')).toBeVisible();
    await sheet.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(sheet.locator('.watch-pick').first()).toBeVisible({ timeout: 8000 });
  } finally { await h.close(); }
});

test('viewers request a suggestion, and a failing model falls back with a quiet note', async () => {
  const ollama = { url: 'http://ollama.example', timeoutMs: 8000, fetchImpl: async () => { await sleep(300); throw new Error('model down'); } };
  const h = await start({ ollama, who: 'viewer' });
  try {
    const { page } = h;
    await watched(h);
    await page.reload();
    await page.getByRole('button', { name: 'What to watch', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'What to watch' });
    await expect(sheet.getByText('Picked by simple rules this time.')).toBeVisible();
    await shot(page, '18-watch-fallback');
    await sheet.getByRole('button', { name: 'Request Blade Runner 2049 (2017)' }).click();
    await expect(page.getByLabel('Movie title')).toHaveValue('Blade Runner 2049');
    await expect(page.getByLabel('Release year (optional)')).toHaveValue('2017');
    await shot(page, '19-watch-request');
    await page.getByRole('button', { name: 'Send request', exact: true }).click();
    await expect(page.getByText('Request sent.', { exact: true })).toBeVisible();
  } finally { await h.close(); }
});

test('What to watch says so when suggestions fail and offers another try', async () => {
  const h = await start();
  try {
    const { page } = h;
    await page.route('**/api/what-to-watch', route => route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'Suggestions are unavailable.' }) }));
    await page.getByRole('button', { name: 'What to watch', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'What to watch' });
    await expect(sheet.getByRole('alert')).toHaveText('Suggestions are unavailable.');
    await shot(page, '20-watch-error');
    await page.unroute('**/api/what-to-watch');
    await sheet.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(sheet.locator('.watch-pick').first()).toBeVisible({ timeout: 8000 });
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
  } finally { await h.close(); }
});

test('Mnemo links use the server key grammar, keep the address when the lookup fails and ignore superseded answers', async () => {
  const h = await start();
  try {
    const { page } = h;
    const resolves = [];
    page.on('request', request => { if (request.url().includes('/api/resolve/')) resolves.push(decodeURIComponent(new URL(request.url()).pathname.split('/').pop())); });
    // Keys the server would refuse (leading zero, a season on a film, a padded season) are not even looked up.
    for (const hash of ['#/title/movie/0603', '#/title/movie/603/s1', '#/title/tv/1399/s01', '#/title/tv/1399/s1000']) {
      await page.evaluate(hash => { location.hash = hash; }, hash);
      await sleep(250);
      expect(await page.evaluate(() => location.hash)).toBe(hash);
    }
    await expect(page.locator('#detail-overlay')).toHaveCount(0);
    expect(resolves).toEqual([]);
    // A lookup that fails leaves the address in place, so reloading tries again; success consumes it.
    await page.route('**/api/resolve/**', route => route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'Lookup failed.' }) }), { times: 1 });
    await page.evaluate(() => { history.replaceState(null, '', '/#/title/movie/603'); location.reload(); });
    await expect(page.locator('#toast')).toHaveText('Lookup failed.');
    expect(await page.evaluate(() => location.hash)).toBe('#/title/movie/603');
    await page.reload();
    await expect(page.locator('#detail-title')).toHaveText('The Matrix');
    expect(await page.evaluate(() => location.hash)).toBe('');
    await page.keyboard.press('Escape');
    // The first link's answer is slow; a second link opened meanwhile wins and the late answer changes nothing.
    await page.route('**/api/resolve/tv%3A1399', async route => { await sleep(1500); await route.continue(); }, { times: 1 });
    await page.evaluate(() => { location.hash = '#/title/tv/1399'; });
    await page.evaluate(() => { location.hash = '#/title/movie/348'; });
    await expect(page.locator('#detail-title')).toHaveText('Alien');
    await sleep(2200);
    await expect(page.locator('#detail-title')).toHaveText('Alien');
  } finally { await h.close(); }
});

test('season rating controls include synced seasons beyond the ones on disk and TMDB', async () => {
  const synced = new Date().toISOString();
  const none = { overall: null, story: null, acting: null, ending: null, enjoyment: null };
  const h = await start({ rpc: { link_pull: () => ({ cursor: '1', items: [{ type: 'tv', tmdb_id: 1399, ratings: none, ratings_at: null, season_ratings: { 5: { ...none, overall: 2.5 } }, season_ratings_at: { 5: synced } }] }) } });
  try {
    const { page } = h;
    await linkNow(h);
    await expect.poll(async () => (await h.ratings())['tv:1399:s5']?.overall).toBe(2.5);
    await page.reload();
    await openTitle(page, 'Game of Thrones');
    const show = page.locator('[data-rating-panel="tv:1399"]');
    await show.getByRole('button', { name: 'Your rating for Game of Thrones' }).click();
    await expect(show.getByRole('button', { name: /^Season \d/ })).toHaveCount(5);
    await show.getByRole('button', { name: /^Season 5/ }).click();
    await expect(show.locator('[data-rate-key="tv:1399:s5"] output').first()).toHaveText('2.5 / 5');
  } finally { await h.close(); }
});

test('a saved rating survives a late Mnemo read and the next edit sends only what changed', async () => {
  const h = await start();
  try {
    const { page } = h;
    await linkNow(h);
    const puts = [];
    page.on('request', request => { if (request.method() === 'PUT' && request.url().includes('/api/ratings/')) puts.push(request.postDataJSON()); });
    // The read leaves before the edit and arrives after its save has settled: it describes a title nobody had rated yet.
    let delivered;
    const late = new Promise(resolve => { delivered = resolve; });
    await page.route('**/api/mnemo/title/movie%3A603', async route => {
      const response = await route.fetch();
      await sleep(1800);
      await route.fulfill({ response });
      delivered();
    }, { times: 1 });
    await openTitle(page, 'The Matrix');
    const box = page.locator('[data-rating-panel="movie:603"]');
    await box.getByRole('button', { name: 'Your rating for The Matrix' }).click();
    await box.getByRole('slider', { name: 'Overall, out of 5' }).fill('3.7');
    await expect.poll(async () => (await h.ratings())['movie:603']?.overall).toBe(3.7);
    await late;
    await sleep(200);
    await expect(box.locator('[data-rate-field="overall"] output')).toHaveText('3.7 / 5');
    await box.getByRole('button', { name: 'Story 5.0 of 5', exact: true }).click();
    await expect.poll(async () => (await h.ratings())['movie:603']?.story).toBe(5);
    expect((await h.ratings())['movie:603'].overall).toBe(3.7);
    expect(puts.at(-1)).toEqual({ story: 5 });
  } finally { await h.close(); }
});

test('the featured reel shows your own Mnemo rating beside the TMDB score, and nothing for an unrated title', async () => {
  const h = await start();
  try {
    const { page } = h;
    await linkNow(h);
    await h.api('PUT', '/api/ratings/movie%3A603', { overall: 4.2 });
    await page.reload();
    const ratings = page.locator('#reel-ratings'), mine = ratings.getByLabel('Your Mnemo rating, 4.2 out of 5');
    await expect(page.locator('#reel')).toBeVisible();
    // Step through the reel: only The Matrix is rated, so the Mnemo score appears there and nowhere else.
    let seen = false;
    for (let step = 0; step < 12 && !seen; step++) {
      await page.locator('#reel').press('ArrowRight');
      await page.waitForTimeout(500);
      const title = await page.locator('.show-title').innerText();
      seen = await mine.count() > 0;
      expect(seen).toBe(title === 'The Matrix');
      await expect(ratings).not.toContainText('N/A');
    }
    expect(seen).toBe(true);
    await expect(mine).toContainText('4.2 / 5');
  } finally { await h.close(); }
});

test('Cancel stops a live suggestion for good: the prepared picks are not replaced', async () => {
  const ollama = { url: 'http://ollama.example', timeoutMs: 8000, fetchImpl: async (_url, init) => {
    await sleep(1500);
    const { format } = JSON.parse(init.body);
    const picks = format.properties.picks.items.properties.key.enum.slice(0, 3).map(key => ({ key, reason: 'Matches what you have been enjoying lately.' }));
    const discover = format.properties.discover.items.properties.key.enum.slice(0, 1).map(key => ({ key, reason: 'Close in tone to The Matrix.' }));
    return Response.json({ message: { content: JSON.stringify({ picks, discover }) } });
  } };
  const h = await start({ ollama });
  try {
    const { page } = h;
    await watched(h);
    const prepared = await h.api('POST', '/api/what-to-watch', { exclude: [] });
    expect(prepared.cached).toBe(true);
    await page.reload();
    await page.getByRole('button', { name: 'What to watch', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'What to watch' });
    await sheet.locator('[data-watch-action=another]').waitFor({ timeout: 8000 });
    await sheet.getByRole('button', { name: 'Re-roll', exact: true }).click();
    await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(sheet.locator('.watch-body.is-thinking')).toHaveCount(0);
    await expect(sheet.locator('.watch-pick')).toHaveCount(prepared.picks.length + prepared.discover.length);
    // The model would have answered by now; the abandoned job must not have written its result.
    await sleep(2500);
    const after = await h.api('POST', '/api/what-to-watch', { exclude: [] });
    expect(after.cached).toBe(true);
    expect(after.generatedAt).toBe(prepared.generatedAt);
    expect(after.picks).toEqual(prepared.picks);
  } finally { await h.close(); }
});

test('Start over asks for a fresh run with nothing excluded when every suggestion has been seen', async () => {
  const h = await start();
  try {
    const { page } = h;
    const pick = (key, itemId, title) => ({ key, itemId, title, year: '1999', reason: 'Because.' });
    const answer = picks => ({ picks, discover: [], source: 'ollama', cached: false, generatedAt: new Date().toISOString(), canSearchDownloads: true, canRequest: false });
    const bodies = [];
    await page.route('**/api/what-to-watch', async route => {
      bodies.push(route.request().postDataJSON());
      const data = bodies.length === 2 ? answer([]) : answer([pick('movie:348', 'alien', 'Alien'), pick('movie:329865', 'arrival', 'Arrival')]);
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) });
    });
    await page.getByRole('button', { name: 'What to watch', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'What to watch' });
    await sheet.getByRole('button', { name: 'Re-roll', exact: true }).click();
    await expect(sheet.getByText('That is everything I would suggest right now.')).toBeVisible();
    await sheet.getByRole('button', { name: 'Start over', exact: true }).click();
    await expect(sheet.locator('.watch-pick')).toHaveCount(2);
    expect(bodies.at(-1)).toEqual({ exclude: [], another: true });
  } finally { await h.close(); }
});

test('a superseded suggestion request is ignored without an error, and Ctrl+K leaves the page for Search', async () => {
  const h = await start();
  try {
    const { page } = h;
    await page.route('**/api/what-to-watch', route => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'A newer request replaced these watch suggestions.', code: 'suggestions-superseded' }) }), { times: 1 });
    await page.getByRole('button', { name: 'What to watch', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'What to watch' });
    await expect(sheet.getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
    await expect(sheet.getByText(/replaced these watch suggestions/)).toHaveCount(0);
    // What to watch is a page like Watch history: the search shortcut closes it and opens Search.
    await page.keyboard.press('Control+k');
    await expect(sheet).toBeHidden();
    await expect(page.locator('#search')).toBeVisible();
  } finally { await h.close(); }
});

const ownedAnswer = {
  picks: [{ key: 'movie:348', itemId: 'alien', title: 'Alien', reason: 'Because you liked quiet horror.' }],
  discover: [], source: 'ollama'
};

test('outgoing What to watch buttons cannot restart or cancel a request during their fades', async () => {
  const h = await start();
  const reply = Promise.withResolvers();
  try {
    const { page } = h;
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const bodies = [];
    await page.route('**/api/what-to-watch', async route => {
      bodies.push(route.request().postDataJSON());
      if (bodies.length === 2) await reply.promise;
      await route.fulfill({ json: ownedAnswer });
    });
    await page.getByRole('button', { name: 'What to watch', exact: true }).click();
    const actions = page.locator('.watch-actions');
    const reroll = actions.getByRole('button', { name: 'Re-roll' });
    await expect(reroll).toBeVisible();
    await expect(page.locator('.wtw-face')).toHaveCount(0);
    expect(await reroll.evaluate(button => {
      button.click();
      const outgoing = button.parentElement.inert;
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      return outgoing;
    })).toBe(true);
    const cancel = actions.getByRole('button', { name: 'Cancel' });
    await expect(cancel).toBeVisible();
    await page.locator('.watch-body').evaluate(body => {
      const actions = body.nextElementSibling;
      window.outgoingCancel = new Promise(resolve => {
        const observer = new MutationObserver(() => {
          const cancel = actions.querySelector('[data-watch-action=cancel]');
          if (body.inert || !cancel) return;
          observer.disconnect();
          const outgoing = actions.inert;
          cancel.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          resolve(outgoing);
        });
        observer.observe(body, { attributes: true });
      });
    });
    reply.resolve();
    expect(await page.evaluate(() => window.outgoingCancel)).toBe(true);
    await expect(reroll).toBeVisible();
    expect(bodies).toEqual([{ exclude: [] }, { exclude: ['movie:348'], another: true }]);
  } finally { reply.resolve(); await h.close(); }
});

test('owned-only picks wait for the full reveal and show a keyboard focus ring on the poster', async () => {
  const h = await start();
  try {
    const { page } = h;
    await page.setViewportSize({ width: 660, height: 480 });
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
    await page.route('**/api/what-to-watch', route => route.fulfill({ json: ownedAnswer }));
    await page.getByRole('button', { name: 'What to watch', exact: true }).click();
    const view = page.getByRole('dialog', { name: 'What to watch' });
    const body = view.locator('.watch-body');
    await expect(view.locator('.watch-pick.landed')).toHaveCount(1);
    await expect(body).toHaveAttribute('inert', '');
    await expect(body).not.toHaveAttribute('inert', '');
    const pick = view.getByRole('button', { name: 'Open Alien' });
    await view.getByRole('button', { name: 'Close What to watch' }).focus();
    await page.keyboard.press('Tab');
    await expect(pick).toBeFocused();
    const flat = pick.locator('.wtw-flat');
    await expect(flat).toHaveCSS('outline-style', 'solid');
    await expect(flat).toHaveCSS('outline-width', '2px');
    await expect(flat).toHaveCSS('clip-path', 'none');
    await expect(flat).toHaveCSS('opacity', '1');
    await expect(flat).toHaveCSS('outline-color', 'rgb(243, 241, 236)');
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(flat).toHaveCSS('outline-color', 'rgb(23, 23, 26)');
  } finally { await h.close(); }
});

test('an audio-only Home shows the What to watch entry only when suggestions are available', async () => {
  const h = await start();
  try {
    const { page } = h;
    let enabled = true;
    await page.route('**/api/library', async route => {
      const response = await route.fetch();
      const library = await response.json();
      const song = { id: 'song', groupId: 'song', title: 'Song', group: 'Song', kind: 'audio', path: 'Song.mp3', format: 'MP3' };
      await route.fulfill({ response, json: { ...library, items: [song], whatToWatchEnabled: enabled } });
    });
    await page.reload();
    const entry = page.getByRole('button', { name: 'What to watch', exact: true });
    await expect(page.getByRole('heading', { name: 'Music & audio' })).toBeVisible();
    await expect(page.locator('#showcase')).toHaveCount(0);
    await expect(entry).toBeVisible();
    await page.route('**/api/what-to-watch', route => route.fulfill({ json: { ...ownedAnswer, picks: [] } }));
    await entry.click();
    await expect(page.getByText('Nothing to suggest yet.', { exact: false })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(entry).toBeFocused();
    enabled = false;
    await page.reload();
    await expect(page.getByRole('button', { name: /^Profile:/ })).toBeVisible();
    await expect(entry).toHaveCount(0);
  } finally { await h.close(); }
});

test('the featured carousel opens What to watch as a page: reels spin, picks land with a reason, a pick opens the title and Esc goes back', async () => {
  const h = await start();
  try {
    const { page } = h;
    const pick = (key, itemId, title) => ({ key, itemId, title, year: 1999, reason: `Because you liked ${title}.` });
    const data = { picks: [pick('movie:348', 'alien', 'Alien'), pick('movie:329865', 'arrival', 'Arrival'), pick('local:primer', 'primer', 'Primer')], discover: [{ key: 'movie:335984', title: 'Blade Runner 2049', year: 2017, reason: 'Close in tone.' }], source: 'ollama', cached: false, generatedAt: new Date().toISOString(), canSearchDownloads: true, canRequest: false };
    await page.route('**/api/what-to-watch', async route => { await sleep(900); await route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) }); });
    // No pill on the landing page and no dice in the dock: the way in sits under the featured title.
    await expect(page.locator('.landing-tools')).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Library' }).getByRole('button', { name: 'What to watch' })).toHaveCount(0);
    const entry = page.locator('#show-meta').getByRole('button', { name: 'What to watch', exact: true });
    await entry.focus();
    await page.keyboard.press('Enter');
    const view = page.getByRole('dialog', { name: 'What to watch' });
    await expect(view.getByRole('heading', { name: 'What to watch', level: 1 })).toBeFocused();
    await expect(view.locator('.watch-reel').first()).toBeVisible();
    await shot(page, '21-watch-reels');
    // While the cards land nothing in them can take focus or a click; the side column waits too.
    await expect(view.locator('.watch-cards [data-detail]').first()).toBeAttached();
    await expect(view.locator('.watch-body')).toHaveAttribute('inert', '');
    await expect(view.locator('.watch-cards .watch-pick.landed')).toHaveCount(3, { timeout: 5000 });
    await expect(view.locator('.watch-reel.spinning')).toHaveCount(0);
    await expect(view.locator('.watch-body')).not.toHaveAttribute('inert', '', { timeout: 3000 });
    const alien = view.getByRole('button', { name: 'Open Alien', exact: true });
    await expect(alien).toContainText('Because you liked Alien.');
    await expect(alien).toHaveAccessibleDescription('Because you liked Alien.');
    const search = view.getByRole('button', { name: 'Search downloads for Blade Runner 2049 (2017)' });
    await expect(search).toHaveAccessibleDescription('Close in tone.');
    await search.focus();
    await expect(search).toBeFocused();
    await expect(view.getByRole('button', { name: /^Play/ })).toHaveCount(0);
    await shot(page, '22-watch-page');
    await page.keyboard.press('Escape');
    await expect(view).toBeHidden();
    await expect(page.locator('#show-meta').getByRole('button', { name: 'What to watch', exact: true })).toBeFocused();
    await entry.click();
    await expect(view.locator('.watch-cards .watch-pick.landed')).toHaveCount(3, { timeout: 5000 });
    await view.getByRole('button', { name: 'Open Arrival', exact: true }).click();
    await expect(page.locator('#detail-title')).toHaveText('Arrival');
    await expect(view).toBeHidden();
    // Back from the title brings the page back with the same picks, without asking again.
    await page.goBack();
    await expect(view.getByRole('button', { name: 'Open Arrival', exact: true })).toBeVisible();
    await expect(view.locator('.watch-reel.spinning')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(view).toBeHidden();
    await expect(entry).toBeFocused();
  } finally { await h.close(); }
});

test('Back brings each What to watch visit back with its own picks, and a reload does not reopen it', async () => {
  const h = await start();
  try {
    const { page } = h;
    const pick = (key, itemId, title) => ({ key, itemId, title, year: 1999, reason: `Because you liked ${title}.` });
    const answer = picks => ({ picks, discover: [], source: 'ollama', cached: false, generatedAt: new Date().toISOString(), canSearchDownloads: true, canRequest: false });
    const bodies = [];
    await page.route('**/api/what-to-watch', async route => {
      bodies.push(route.request().postDataJSON());
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify(bodies.length === 1 ? answer([pick('movie:348', 'alien', 'Alien')]) : answer([pick('local:primer', 'primer', 'Primer')])) });
    });
    const entry = page.locator('#show-meta').getByRole('button', { name: 'What to watch', exact: true });
    const view = page.getByRole('dialog', { name: 'What to watch' });
    await entry.click();
    await expect(view.getByRole('button', { name: 'Open Alien', exact: true })).toBeVisible();
    await page.keyboard.press('Control+k');
    await expect(view).toBeHidden();
    // The way in lives on the featured carousel, so go back to it through the brand, not Back.
    await page.getByRole('button', { name: 'Matro, back to landing', exact: true }).click();
    await entry.click();
    await expect(view.getByRole('button', { name: 'Open Primer', exact: true })).toBeVisible();
    await page.goBack();
    await expect(view).toBeHidden();
    // Back walks past the landing and Search to the first visit.
    for (let step = 0; step < 3 && !(await view.isVisible()); step++) await page.goBack();
    await expect(view.getByRole('button', { name: 'Open Alien', exact: true })).toBeVisible();
    await expect(view.getByRole('button', { name: 'Open Primer', exact: true })).toHaveCount(0);
    expect(bodies).toHaveLength(2);
    await page.reload();
    await expect(page.getByRole('button', { name: /^Profile:/ })).toBeVisible();
    await expect(view).toHaveCount(0);
  } finally { await h.close(); }
});

test('closing What to watch mid-spin stops the reels and the slow-answer timer', async () => {
  const h = await start();
  try {
    const { page } = h;
    await page.route('**/api/what-to-watch', async route => { await sleep(3000); await route.continue().catch(() => {}); });
    await expect(page.locator('#show-meta').getByRole('button', { name: 'What to watch', exact: true })).toBeVisible();
    const result = await page.evaluate(async () => {
      const set = window.setTimeout, clear = window.clearTimeout, waits = new Set(), fired = [];
      window.setTimeout = (fn, ms, ...rest) => { const id = set((...args) => { if (waits.delete(id)) fired.push(ms); fn(...args); }, ms, ...rest); if (ms === 250) waits.add(id); return id; };
      window.clearTimeout = id => { waits.delete(id); clear(id); };
      document.querySelector('[data-action=what-to-watch]').click();
      // The click handler opens the page a moment later, well inside the 250 ms before the slow-answer note.
      await new Promise(resolve => requestAnimationFrame(resolve));
      const reels = document.getAnimations().filter(animation => animation.effect?.target?.closest?.('.watch-reel'));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await new Promise(resolve => set(resolve, 600));
      window.setTimeout = set; window.clearTimeout = clear;
      return { reels: reels.length, running: reels.filter(animation => animation.playState !== 'idle').length, pending: waits.size, fired, open: !!document.querySelector('.watch-layer') };
    });
    expect(result.reels).toBeGreaterThan(0);
    expect(result).toMatchObject({ running: 0, pending: 0, fired: [], open: false });
  } finally { await h.close(); }
});

test('a request suggestion opens Requests with the form filled in', async () => {
  const ollama = { url: 'http://ollama.example', timeoutMs: 8000, fetchImpl: async () => { await sleep(300); throw new Error('model down'); } };
  const h = await start({ ollama, who: 'viewer' });
  try {
    const { page } = h;
    await watched(h);
    await page.reload();
    const requests = page.locator('.dock [data-tab="movie-requests"]');
    await page.locator('#show-meta').getByRole('button', { name: 'What to watch', exact: true }).click();
    await page.getByRole('dialog', { name: 'What to watch' }).getByRole('button', { name: 'Request Blade Runner 2049 (2017)' }).click();
    await expect(requests).toHaveAttribute('aria-current', 'page');
    await expect(page.getByLabel('Movie title')).toHaveValue('Blade Runner 2049');
  } finally { await h.close(); }
});

test('the title page folds TMDB and your Mnemo rating into one line that opens in place and folds back on Escape', async () => {
  const h = await start();
  try {
    const { page } = h;
    await linkNow(h);
    await openTitle(page, 'The Matrix');
    const box = page.locator('[data-rating-panel="movie:603"]'), toggle = box.getByRole('button', { name: 'Your rating for The Matrix' });
    await expect(box.locator('.rating-tmdb')).toContainText('7.5');
    await expect(page.locator('.ratings')).toHaveCount(1);
    const line = await box.locator('.ratings-line').boundingBox();
    expect(line.height).toBeLessThan(60);
    await expect(box.locator('.rating-drawer')).toBeHidden();
    await toggle.click();
    await expect(box.locator('.rating-drawer')).toBeVisible();
    await expect(box.getByRole('slider', { name: 'Overall, out of 5' })).toBeVisible();
    // The drawer is not a card: no fill, no border.
    expect(await box.locator('.rating-drawer').evaluate(el => { const c = getComputedStyle(el); return [c.backgroundColor, c.borderTopWidth]; })).toEqual(['rgba(0, 0, 0, 0)', '0px']);
    await toggle.focus(); await page.keyboard.press('Escape');
    await expect(box.locator('.rating-drawer')).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#detail-overlay')).toBeVisible();
    await toggle.click(); await toggle.click();
    await expect(box.locator('.rating-drawer')).toBeHidden();
    // One Mnemo control, labelled "Mnemo", and the rating is not repeated at the top.
    await expect(page.locator('[data-action="open-mnemo"]')).toHaveCount(1);
    await expect(page.locator('#mnemo-link')).toHaveText('Mnemo');
    await expect(page.locator('.title-links')).not.toContainText(/\d\.\d/);
    // A film has no Play on device and no Mark complete pill; Mark watched is a quiet text action.
    await expect(page.getByRole('button', { name: /Play on device|Mark complete/ })).toHaveCount(0);
    await expect(page.locator('.detail-actions .text-button.mark-watched')).toHaveText('Mark watched');
  } finally { await h.close(); }
});

test('a long description shows a few lines with a More toggle that grows it, and a short one has no toggle', async () => {
  const h = await start();
  try {
    const { page } = h;
    await openTitle(page, 'Alien');
    const text = page.locator('#detail-overview'), more = page.getByRole('button', { name: 'More', exact: true });
    await expect(more).toBeVisible();
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    const short = (await text.boundingBox()).height;
    expect(short).toBeLessThan(120);
    await more.focus(); await page.keyboard.press('Enter');
    const less = page.getByRole('button', { name: 'Less', exact: true });
    await expect(less).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(async () => (await text.boundingBox()).height).toBeGreaterThan(short + 40);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await text.boundingBox()).height).toBeLessThan(120);
    await leave(page);
    await openTitle(page, 'Arrival');
    await expect(page.locator('#detail-overview')).toHaveText('A quiet fixture film.');
    await expect(page.locator('[data-more-toggle]')).toBeHidden();
  } finally { await h.close(); }
});
