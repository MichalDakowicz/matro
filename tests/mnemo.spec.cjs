// Mnemo link, ratings and What to watch in the web UI, run in the desktop receiver with a mocked Mnemo, TMDB and Ollama.
const { test, expect } = require('@playwright/test');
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

async function start(browser, { rpc = {}, ollama = { url: '' }, who = 'head', initScript } = {}) {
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
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  if (initScript) await page.addInitScript(initScript);
  await page.goto(base);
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
      await context.close();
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
test('account settings link Mnemo with a code, wait for approval and unlink after confirming', async ({ browser }) => {
  const h = await start(browser, { initScript: () => {
    const raw = window.setTimeout;
    window.setTimeout = (fn, ms, ...args) => raw(fn, ms === 2000 ? 100 : ms, ...args);
  } });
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

test('ratings use Mnemo scales: overall, four categories, per season, cleared, kept on reload', async ({ browser }) => {
  const h = await start(browser);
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

test('a saved rating survives a late Mnemo read and the next edit sends only what changed', async ({ browser }) => {
  const h = await start(browser);
  try {
    const { page } = h;
    await linkNow(h);
    const puts = [];
    page.on('request', request => { if (request.method() === 'PUT' && request.url().includes('/api/ratings/')) puts.push(request.postDataJSON()); });
    // The read leaves before the edit and arrives after its save has settled: it describes a title nobody had rated yet.
    let delivered, releaseLate;
    const late = new Promise(resolve => { delivered = resolve; });
    const hold = new Promise(resolve => { releaseLate = resolve; });
    await page.route('**/api/mnemo/title/movie%3A603', async route => {
      const response = await route.fetch();
      await hold;
      await route.fulfill({ response });
      delivered();
    }, { times: 1 });
    await openTitle(page, 'The Matrix');
    const box = page.locator('[data-rating-panel="movie:603"]');
    await box.getByRole('button', { name: 'Your rating for The Matrix' }).click();
    await box.getByRole('slider', { name: 'Overall, out of 5' }).fill('3.7');
    await expect.poll(async () => (await h.ratings())['movie:603']?.overall).toBe(3.7);
    releaseLate();
    await late;
    await sleep(50);
    await expect(box.locator('[data-rate-field="overall"] output')).toHaveText('3.7 / 5');
    await box.getByRole('button', { name: 'Story 5.0 of 5', exact: true }).click();
    await expect.poll(async () => (await h.ratings())['movie:603']?.story).toBe(5);
    expect((await h.ratings())['movie:603'].overall).toBe(3.7);
    expect(puts.at(-1)).toEqual({ story: 5 });
  } finally { await h.close(); }
});

test('the dock covers neither Re-roll on a phone width nor the status line on a wide one', async ({ browser }) => {
  const h = await start(browser);
  try {
    const { page } = h;
    const data = { picks: [{ key: 'movie:348', itemId: 'alien', title: 'Alien', year: 1999, reason: 'A long night.' }], discover: [], source: 'fallback', cached: false };
    await page.route('**/api/what-to-watch', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) }));
    await page.setViewportSize({ width: 390, height: 800 });
    await page.locator('#show-meta').getByRole('button', { name: 'What to watch', exact: true }).click();
    const view = page.getByRole('dialog', { name: 'What to watch' });
    const reroll = view.getByRole('button', { name: 'Re-roll' });
    await reroll.scrollIntoViewIfNeeded();
    await expect.poll(() => reroll.evaluate(button => {
      const box = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    })).toBe(true);
    await page.setViewportSize({ width: 1280, height: 800 });
    const dock = await page.getByRole('navigation', { name: 'Library' }).boundingBox();
    const status = await view.getByText('the suggestion model was not available').boundingBox();
    expect(status.y).toBeGreaterThanOrEqual(dock.y + dock.height);
  } finally { await h.close(); }
});

test('the featured carousel opens What to watch as a page: reels spin, picks land with a reason, a pick opens the title and Esc goes back', async ({ browser }) => {
  const h = await start(browser);
  try {
    const { page } = h;
    const pick = (key, itemId, title) => ({ key, itemId, title, year: 1999, reason: `Because you liked ${title}.` });
    const data = { picks: [pick('movie:348', 'alien', 'Alien'), pick('movie:329865', 'arrival', 'Arrival'), pick('local:primer', 'primer', 'Primer')], discover: [{ key: 'movie:335984', title: 'Blade Runner 2049', year: 2017, reason: 'Close in tone.' }], source: 'ollama', cached: false, generatedAt: new Date().toISOString(), canSearchDownloads: true, canRequest: false };
    let releasePicks;
    const holdPicks = new Promise(resolve => { releasePicks = resolve; });
    await page.route('**/api/what-to-watch', async route => { await holdPicks; await route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) }); });
    // No pill on the landing page and no dice in the dock: the way in sits under the featured title.
    await expect(page.locator('.landing-tools')).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Library' }).getByRole('button', { name: 'What to watch' })).toHaveCount(0);
    // The light theme veils distant posters; the centre one must stay clear.
    await page.evaluate(() => window.matroTheme.set('light'));
    const centre = () => page.locator('.reel-poster').evaluateAll(posters => getComputedStyle(posters.reduce((a, b) => Number(b.style.zIndex) > Number(a.style.zIndex) ? b : a), '::before').opacity);
    await expect.poll(centre).toBe('0');
    const entry = page.locator('#show-meta').getByRole('button', { name: 'What to watch', exact: true });
    await entry.focus();
    await page.keyboard.press('Enter');
    const view = page.getByRole('dialog', { name: 'What to watch' });
    await expect(view.getByRole('heading', { name: 'What to watch', level: 1 })).toBeFocused();
    await expect(view.locator('.watch-reel').first()).toBeVisible();
    await shot(page, '21-watch-reels');
    releasePicks();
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
