const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { fixtures, bitmapFixture, narrowRows } = require('./fixtures.cjs');
const { dropdown } = require('./dropdown.cjs');
const { dragBandHoles, hitTest } = require('./window-chrome.cjs');
const { describe, ffmpeg, probe, run } = require('../packages/core/desktop/media.cjs');

function launchOptions(profile) {
  const env = { ...process.env, MATRO_USER_DATA: profile, MATRO_METADATA: 'off' }; delete env.ELECTRON_RUN_AS_NODE;
  return process.env.MATRO_EXECUTABLE ? { executablePath: process.env.MATRO_EXECUTABLE, args: [`--user-data-dir=${profile}`], env } : { args: [path.resolve(__dirname, '..')], env };
}

function writeDirectVideo(source, file, loops = 0) {
  return run(ffmpeg, ['-y', '-v', 'error', '-stream_loop', String(loops), '-i', source, '-map', '0:v:0', '-map', '0:a:0', '-c', 'copy', '-movflags', '+faststart', file]);
}

test('desktop plays compatible files directly with MediaSource available and seeks on the same source', async ({}, testInfo) => {
  const profile = testInfo.outputPath('profile'), file = path.join(profile, 'Northbound.mp4');
  await fs.mkdir(profile, { recursive: true });
  const { mkv } = await fixtures();
  await writeDirectVideo(mkv, file);
  const app = await electron.launch(launchOptions(profile));
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, file);
    await page.getByRole('button', { name: 'Open files', exact: true }).click();
    const player = page.locator('video');
    await expect.poll(() => player.evaluate(video => video.currentTime)).toBeGreaterThan(.2);
    const src = await player.getAttribute('src');
    expect(src).toMatch(/^http:\/\/127\.0\.0\.1:/);
    await page.locator('#seek').evaluate(el => { el.value = '6'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    await expect.poll(() => player.evaluate(video => video.currentTime)).toBeGreaterThanOrEqual(5.9);
    await expect(player).toHaveAttribute('src', src);
  } finally { await app.close(); }
});

test('a movie in progress renders its poster bar and time left', async ({}, testInfo) => {
  const profile = testInfo.outputPath('profile'), file = path.join(testInfo.outputPath('profile'), 'North.mkv');
  await fs.mkdir(profile, { recursive: true });
  await fs.writeFile(file, '');
  const item = describe(file);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items: [item], folders: [], progress: { [item.id]: { position: 25, duration: 100, completed: false, updated: Date.now() } } }));
  const app = await electron.launch(launchOptions(profile));
  try {
    const page = await app.firstWindow();
    await expect(page.locator('.card .progress-fill')).toHaveAttribute('data-progress', '25');
    await expect(page.locator('.continue-card .card-meta')).toHaveText('1:15 left');
  } finally { await app.close(); }
});

test('time left uses the probed file length over a stale saved one', async ({}, testInfo) => {
  const profile = testInfo.outputPath('profile'), file = path.join(testInfo.outputPath('profile'), 'North.mkv');
  await fs.mkdir(profile, { recursive: true });
  await fs.copyFile((await fixtures()).mkv, file);
  const item = describe(file), { duration } = await probe(file);
  const entry = { position: 3, duration: 5000, completed: false, updated: Date.now() };
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items: [item], folders: [], progress: { [item.id]: entry } }));
  const app = await electron.launch(launchOptions(profile));
  try {
    const page = await app.firstWindow(), left = Math.floor(duration - 3);
    await expect(page.locator('.continue-card .card-meta')).toHaveText(`0:${String(left).padStart(2, '0')} left`);
    expect((await page.evaluate(() => window.matro.load())).items[0].duration).toBe(duration);
  } finally { await app.close(); }
});

test('the first playback probe publishes and saves the file length before any checkpoint', async ({}, testInfo) => {
  const profile = testInfo.outputPath('profile'), file = path.join(profile, 'North.mkv');
  await fs.mkdir(profile, { recursive: true });
  await fs.copyFile((await fixtures()).mkv, file);
  const item = describe(file), library = path.join(profile, 'library.json');
  await fs.writeFile(library, JSON.stringify({ libraryVersion: 2, items: [item], folders: [], progress: {} }));
  const app = await electron.launch(launchOptions(profile));
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole('button', { name: 'Open North', exact: true })).toBeVisible();
    const length = await page.evaluate(async id => {
      let published;
      const unsubscribe = window.matro.onDownloads(({ items }) => { published = items.find(item => item.id === id)?.duration; });
      try { return { inspected: (await window.matro.inspect(id)).duration, published }; }
      finally { unsubscribe(); }
    }, item.id);
    expect(length.inspected).toBeGreaterThan(0);
    expect(length.published).toBe(length.inspected);
    const saved = JSON.parse(await fs.readFile(library, 'utf8'));
    expect(saved.progress).toEqual({});
    expect(saved.items[0].duration).toBe(length.inspected);
    const [size, mtime] = saved.items[0].durationKey.split(':').map(Number);
    const stat = await fs.stat(file);
    expect(size).toBe(stat.size);
    expect(mtime).toBeCloseTo(stat.mtimeMs, 2);
  } finally { await app.close(); }
});

test('window chrome: drag band, hidden controls strip and a dock that survives background updates', async ({}, testInfo) => {
  const profile = testInfo.outputPath('profile');
  await fs.mkdir(profile, { recursive: true });
  const file = path.join(profile, 'North.mkv'); await fs.writeFile(file, '');
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items: [await describe(file)], folders: [] }));
  const app = await electron.launch(launchOptions(profile));
  try {
    const page = await app.firstWindow();
    await expect(page.locator('.dock-wrap')).toBeVisible();
    const region = selector => page.locator(selector).first().evaluate(el => getComputedStyle(el).getPropertyValue('-webkit-app-region'));
    // The full-width band is only the 18px above the dock; the dock glass and the brand zone drag, their buttons do not.
    expect(await region('.titlebar')).toBe('drag');
    expect(await page.locator('.titlebar').evaluate(el => el.getBoundingClientRect().height)).toBeLessThanOrEqual(18);
    for (const selector of ['.dock-wrap', '.window-zone']) expect(await region(selector)).toBe('drag');
    for (const selector of ['.dock-item', '.brand', '.corner-hot', '.win-strip']) expect(await region(selector)).toBe('no-drag');
    // The strip waits hidden, comes out of the top-right corner, and goes again once the pointer leaves.
    const strip = page.locator('.win-strip');
    await expect(strip).toHaveCSS('opacity', '0');
    const width = await page.evaluate(() => innerWidth);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.mouse.move(width - 40, 300); await page.mouse.move(width - 40, 1); await page.mouse.move(width - 41, 0);
    await expect(strip).toHaveCSS('opacity', '1', { timeout: 3000 });
    await page.mouse.move(width / 2, 400); await expect(strip).toHaveCSS('opacity', '0', { timeout: 3000 });
    // Leaving the window while the strip is open hides it.
    await page.mouse.move(width - 40, 300); await page.mouse.move(width - 40, 0); await expect(strip).toHaveCSS('opacity', '1', { timeout: 3000 });
    await page.evaluate(() => document.documentElement.dispatchEvent(new PointerEvent('pointerleave')));
    await expect(strip).toHaveCSS('opacity', '0', { timeout: 3000 });
    // Walking down the right edge into the top zone keeps the meter filling instead of restarting it.
    await page.mouse.move(width - 2, 70); await page.waitForTimeout(450); await page.mouse.move(width - 2, 2); await page.mouse.move(width - 60, 1);
    const fill = await page.locator('.edge-meter').evaluate(el => Number(/scaleX\(([\d.e-]+)\)/.exec(el.style.transform)?.[1] ?? 0));
    expect(fill === 0 || fill > .5).toBe(true);
    await expect(strip).toHaveCSS('opacity', '1', { timeout: 3000 });
    await page.mouse.move(width / 2, 400); await expect(strip).toHaveCSS('opacity', '0', { timeout: 3000 });
    // Fullscreen: no hot zone, no meter, no strip.
    await page.evaluate(() => document.body.classList.add('fullscreen'));
    await expect(page.locator('.corner-hot').first()).toBeHidden();
    await page.mouse.move(width - 40, 300); await page.mouse.move(width - 40, 0); await page.waitForTimeout(900);
    await page.evaluate(() => document.body.classList.remove('fullscreen'));
    await expect(strip).toHaveCSS('opacity', '0');
    // Keyboard: focus inside the strip reveals it.
    await strip.getByRole('button', { name: 'Minimize' }).focus();
    await expect(strip).toHaveCSS('opacity', '1');
    await page.keyboard.press('Escape'); await expect(strip).toHaveCSS('opacity', '0');
    // Reduced motion: no meter, the corner shows the strip directly.
    await page.evaluate(() => document.body.classList.add('reduce-motion'));
    await page.mouse.move(width - 40, 300); await page.mouse.move(width - 40, 0);
    await expect(strip).toHaveCSS('opacity', '1');
    // A background metadata update re-renders the page but keeps the same dock node.
    await page.evaluate(() => { window.__dock = document.querySelector('.dock-wrap'); });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('library:metadata', {}));
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.__dock === document.querySelector('.dock-wrap') && document.querySelector('.dock-wrap').isConnected)).toBe(true);
  } finally { await app.close(); }
});

test('restored window: the whole band drags, the corner reveals the strip and the page has no scrollbar gutter', async ({}, testInfo) => {
  const profile = testInfo.outputPath('profile');
  await fs.mkdir(profile, { recursive: true });
  const items = await Promise.all(['North', 'South', 'East'].map(async name => { const file = path.join(profile, `${name}.mkv`); await fs.writeFile(file, ''); return describe(file); }));
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items, folders: [], preferences: { motion: 'off' } }));
  const app = await electron.launch(launchOptions(profile));
  try {
    const page = await app.firstWindow();
    await expect(page.locator('.reel-glow')).toHaveCount(1);
    // A restored frameless window keeps a resize border along its top edge, which is where the 4px hot zones used to be.
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized())).toBe(true);
    await app.evaluate(({ BrowserWindow }) => { const win = BrowserWindow.getAllWindows()[0]; win.unmaximize(); win.setBounds({ x: 80, y: 80, width: 1200, height: 800 }); });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1200);
    await page.evaluate(() => { document.querySelector('.page').style.minHeight = '4000px'; });
    // The reel's glow and everything scrolled up under the band used to cut it away, since they come later in the document.
    expect(await dragBandHoles(page)).toEqual([]);
    await page.evaluate(() => { document.querySelector('.shell').scrollTop = 700; });
    expect(await dragBandHoles(page)).toEqual([]);
    const band = [100, 300, 500, 700, 860].map(x => [x, 8]), corner = [[1100, 8], [1195, 40]];
    const hits = await hitTest(app, [...band, ...corner]);
    if (hits) expect(hits).toEqual([...band.map(() => 2), ...corner.map(() => 1)]);
    for (const [x, y] of corner) expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y).className, [x, y])).toMatch(/corner-hot/);
    // Shoving the pointer past the corner leaves the page; that reveals the strip. Leaving through the top elsewhere does not.
    const strip = page.locator('.win-strip'), leave = (x, y) => page.evaluate(([x, y]) => document.documentElement.dispatchEvent(new PointerEvent('pointerleave', { clientX: x, clientY: y })), [x, y]);
    await page.mouse.move(400, 40); await leave(400, 2); await page.waitForTimeout(400);
    await expect(strip).toHaveCSS('opacity', '0');
    await page.mouse.move(1100, 40); await leave(1100, 2);
    await expect(strip).toHaveCSS('opacity', '1', { timeout: 3000 });
    await page.mouse.move(600, 400); await expect(strip).toHaveCSS('opacity', '0', { timeout: 3000 });
    // The page scroller has no gutter; a thumb floats over the page while it scrolls, in both themes.
    for (const theme of ['dark', 'light']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      expect(await page.locator('.shell').evaluate(el => el.offsetWidth - el.clientWidth)).toBe(0);
      await page.mouse.move(600, 400); await page.mouse.wheel(0, 300);
      await expect(page.locator('.scroll-rail')).toHaveClass(/on/);
      await expect(page.locator('.scroll-rail')).not.toHaveClass(/on/, { timeout: 3000 });
    }
  } finally { await app.close(); }
});

test('the featured reel starts on a different title when reopened', async ({}, testInfo) => {
  const profile = testInfo.outputPath('profile');
  await fs.mkdir(profile, { recursive: true });
  const items = await Promise.all(['North', 'South'].map(async name => {
    const file = path.join(profile, `${name}.mkv`);
    await fs.writeFile(file, '');
    return describe(file);
  }));
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items, folders: [], preferences: { motion: 'off' } }));
  const app = await electron.launch(launchOptions(profile));
  try {
    const page = await app.firstWindow();
    const title = page.locator('.show-title');
    await expect(title).toHaveText(/^(North|South)$/);
    const first = await title.textContent(), other = first === 'North' ? 'South' : 'North';
    await page.locator('#reel').press('ArrowRight');
    await expect(title).toHaveText(other);
    const movies = page.getByRole('button', { name: 'Movies 2', exact: true });
    await movies.click();
    await expect(movies).toHaveAttribute('aria-current', 'page');
    await expect(title).toHaveCount(0);
    await movies.click();
    await expect(title).toHaveText(other);
    await page.reload();
    await expect(title).toHaveText(first);
  } finally { await app.close(); }
});

test('desktop update checks require opt-in and remember the setting across launches', async ({}, testInfo) => {
  test.skip(!!process.env.MATRO_EXECUTABLE, 'The update fixture launches the source app');
  const profile = testInfo.outputPath('profile');
  const endpoint = 'https://api.github.com/repos/MichalDakowicz/matro/releases/latest';
  const releasePage = 'https://github.com/MichalDakowicz/matro/releases/tag/v999.0.0';
  const options = { ...launchOptions(profile), args: [path.join(__dirname, 'update-check-host.cjs'), '--local'] };
  await fs.mkdir(profile, { recursive: true });
  let app;
  const fixture = () => app.evaluate(() => globalThis.matroUpdateFixture);
  async function openSettings(theme) {
    app = await electron.launch(options);
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'Settings', exact: true }).press('Enter');
    await page.getByRole('button', { name: theme, exact: true }).press('Enter');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme.toLowerCase());
    return page.getByRole('switch', { name: 'Check for updates' });
  }
  try {
    let toggle = await openSettings('Dark');
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect((await fixture()).requests).toEqual([]);
    await toggle.press('Space');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await expect(toggle).toBeFocused();
    await expect.poll(async () => (await fixture()).opened).toEqual([releasePage]);
    expect((await fixture()).requests).toEqual([{ url: endpoint, credentials: 'omit' }]);
    expect((await fixture()).offers).toEqual(['Matro 999.0.0 is available.']);
    await app.close();

    toggle = await openSettings('Light');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await expect.poll(async () => (await fixture()).opened).toEqual([releasePage]);
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await app.evaluate(() => { globalThis.matroUpdateFixture.status = 503; });
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await expect.poll(async () => (await fixture()).requests.length).toBe(2);
    expect((await fixture()).offers).toHaveLength(1);
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await app.close();

    toggle = await openSettings('Dark');
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect((await fixture()).requests).toEqual([]);
  } finally {
    await app?.close();
  }
});

test('desktop picture-in-picture keeps playback and watch progress on the same video', async ({}, testInfo) => {
  const { mkv } = await fixtures(), profile = testInfo.outputPath('profile');
  const file = path.join(profile, `${path.parse(mkv).name}.mp4`), item = describe(file);
  await fs.mkdir(profile, { recursive: true });
  // Keep the clip playing through both native PiP transitions and the progress checkpoint.
  await writeDirectVideo(mkv, file, 2);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items: [item], folders: [] }));
  const app = await electron.launch(launchOptions(profile));
  try {
    const page = await app.firstWindow();
    const pip = page.getByRole('button', { name: 'Picture-in-picture', exact: true }), video = page.locator('video');
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    // Outside a segment the skip button is gone, subtitles or not.
    await page.getByRole('button', { name: 'Audio and subtitles', exact: true }).press('Enter');
    await expect(page.locator('[data-audio]')).toHaveCount(1);
    await expect(page.locator('[data-subtitle]:not([data-subtitle="off"])')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('#skip-segment')).toBeHidden();
    const supported = await page.evaluate(() => document.pictureInPictureEnabled && typeof HTMLVideoElement.prototype.requestPictureInPicture === 'function');
    if (!supported) { await expect(pip).toBeHidden(); return; }
    await expect(pip).toBeVisible();
    const originalVideo = await video.elementHandle();
    const inPictureInPicture = () => originalVideo.evaluate(v => document.pictureInPictureElement === v);
    const saved = () => page.evaluate(async id => (await window.matro.load()).progress[id]?.position || 0, item.id);
    const before = await saved();
    await pip.press('Enter');
    await expect.poll(inPictureInPicture).toBe(true);
    await expect(pip).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(saved, { timeout: 9000 }).toBeGreaterThan(before + 1);
    await pip.press('Enter');
    await expect.poll(inPictureInPicture).toBe(false);
    await expect(pip).toHaveAttribute('aria-pressed', 'false');
    expect(await video.evaluate(v => v.currentTime)).toBeGreaterThan(before + 1);
    await video.hover(); // Reveal controls if they idled while PiP was open.
    await pip.click();
    await expect.poll(inPictureInPicture).toBe(true);
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await expect(video).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.pictureInPictureElement === null)).toBe(true);
  } finally { await app.close(); }
});
test('the selected movie metadata language updates the grid title and poster', async ({}, testInfo) => {
  test.skip(!!process.env.MATRO_EXECUTABLE, 'Packaged builds do not accept fixture TMDB endpoints');
  const profile = testInfo.outputPath('profile');
  await fs.mkdir(profile, { recursive: true });
  const file = path.join(profile, 'Day of the Wacko (2002).mkv');
  await fs.writeFile(file, '');
  const item = describe(file);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items: [item], folders: [] }));
  const pixels = await fs.readFile(path.join(__dirname, '../assets/icon.png'));
  const movie = { id: 42, title: 'Day of the Wacko', original_title: 'Dzień świra', original_language: 'pl',
    release_date: '2002-06-07', poster_path: '/en.png' };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/images/')) { res.setHeader('Content-Type', 'image/png'); res.end(pixels); return; }
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/tmdb/search/movie') { res.end(JSON.stringify({ results: [movie] })); return; }
    const polish = url.searchParams.get('language') === 'pl-PL';
    res.end(JSON.stringify(polish ? { ...movie, overview: 'Polski opis', images: { posters: [{ iso_639_1: 'pl', file_path: '/pl.png' }] } } : movie));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const launch = launchOptions(profile);
  Object.assign(launch.env, { MATRO_METADATA: '', TMDB_ACCESS_TOKEN: 'fixture', MATRO_TMDB_API: base + '/tmdb', MATRO_TMDB_IMAGES: base + '/images' });
  let app;
  try {
    app = await electron.launch(launch);
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'Movies 1', exact: true }).click();
    const card = name => page.getByRole('button', { name: `Open ${name}`, exact: true }).and(page.locator('.card'));
    await card('Day of the Wacko').click();
    await page.getByRole('button', { name: 'Fix metadata' }).click();
    const dialog = page.getByRole('dialog', { name: 'Fix metadata' });
    await dropdown(dialog.locator('#match-language')).pick('Polski');
    await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Dzień świra', exact: true })).toBeVisible();
    await expect(page.getByText('Polski opis')).toBeVisible();
    await page.getByRole('button', { name: 'Close details', exact: true }).click();
    await expect(card('Dzień świra')).toBeVisible();
    const poster = page.getByRole('button', { name: 'Open Dzień świra', exact: true }).locator('.cover img');
    await expect(poster).toHaveAttribute('src', 'artwork/movie-42-pl-PL-poster.jpg');
    await expect.poll(() => poster.evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
  } finally {
    await app?.close();
    await new Promise(resolve => server.close(resolve));
  }
});

test('existing automatic skip markers are corrected when the desktop library opens', async () => {
  const f = await fixtures(), profile = path.join(f.dir, `legacy-markers-${Date.now()}`);
  await fs.mkdir(profile); const item = describe(f.mkv);
  const marker = (type, start, end) => ({ type, start, end, source: 'automatic' });
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, folders: [], items: [item], queue: [], progress: {}, preferences: { autoplay: false, volume: .3 }, markers: { [item.id]: [marker('intro', 0, 1), marker('intro', 4, 7), marker('recap', 7, 8), marker('outro', 8, 10)] } }));
  const app = await electron.launch(launchOptions(profile));
  try {
    const page = await app.firstWindow();
    const state = await page.evaluate(() => window.matro.load());
    expect(state.markers[item.id]).toEqual([marker('intro', 4, 7), marker('outro', 8, 10)]);
  } finally { await app.close(); }
});

test('existing folder library migrates to two shows and one movie without losing progress', async () => {
  const root = path.resolve(__dirname, '../.test-media', `grouping-${Date.now()}`);
  const media = path.join(root, 'Media'), shows = path.join(media, 'Shows'), movies = path.join(media, 'Movies');
  const files = ['Movies/Akira/Akira (1988).mkv'];
  for (let season = 1; season <= 2; season++) for (let episode = 1; episode <= 10; episode++) files.push(`Shows/Cyberpunk Edgerunners/S0${season}/S0${season}E${String(episode).padStart(2, '0')} - Episode.mkv`);
  files.push('Shows/Over The Garden Wall/.Pre Tome of the Unknown.mp4');
  for (let episode = 1; episode <= 10; episode++) files.push(`Shows/Over The Garden Wall/Chapter ${episode} - Episode.mp4`);
  for (const file of files) { const target = path.join(media, file); await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, ''); }
  const items = files.map(file => describe(path.join(media, file), file.startsWith('Shows/') ? shows : movies));
  const watched = items[1].id;
  const profile = path.join(root, 'profile'); await fs.mkdir(profile, { recursive: true });
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ folders: [shows, movies], items, progress: { [watched]: { position: 120, duration: 1000 } }, queue: [watched], preferences: { volume: .5, autoplay: true } }));
  const app = await electron.launch(launchOptions(profile)); const page = await app.firstWindow();
  try {
    await expect(page.getByRole('button', { name: 'Shows 2', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Movies 1', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open Cyberpunk Edgerunners', exact: true })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Open Over The Garden Wall', exact: true })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Open Akira', exact: true })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Open S01', exact: true })).toHaveCount(0);
    await expect(page.getByText('2 seasons · 20 episodes', { exact: true })).toBeVisible();
    await expect(page.getByText('1 season · 11 episodes', { exact: true })).toBeVisible();
    await page.screenshot({ path: 'test-results/folder-library.png' });
    await page.getByRole('button', { name: 'Open Over The Garden Wall', exact: true }).click();
    await expect(page.locator('.episode-row')).toHaveCount(11);
    await expect(page.locator('.episode-code').first()).toHaveText('S1 E1');
    await expect(page.locator('.episode-code').last()).toHaveText('S1 E11');
    await page.getByRole('button', { name: 'Close details', exact: true }).click();
    const state = await page.evaluate(() => window.matro.load());
    expect(state.progress[watched].position).toBe(120); expect(state.queue).toBeUndefined(); expect(state.libraryVersion).toBe(2);
    // Adding the encompassing Media root must not duplicate already scanned files.
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, media);
    await page.getByRole('button', { name: 'Folders', exact: true }).click();
    await page.getByRole('button', { name: 'Add folder', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Shows 2', exact: true })).toBeVisible();
    expect((await page.evaluate(() => window.matro.load())).items).toHaveLength(32);
    await page.getByRole('button', { name: 'Rescan folders', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Movies 1', exact: true })).toBeVisible();
    expect((await page.evaluate(() => window.matro.load())).items).toHaveLength(32);
  } finally { await app.close(); }
});

test('desktop library, MKV playback, tracks, seeking, Up next and persistence', async () => {
  const f = await fixtures();
  const profile = path.join(f.dir, `profile-${Date.now()}`); await fs.mkdir(profile, { recursive: true });
  const launch = launchOptions(profile);
  let app = await electron.launch(launch);
  let page = await app.firstWindow();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  try {
    await expect(page.getByRole('heading', { name: 'Your collection. Your kind of player.' })).toBeVisible();
    await page.screenshot({ path: 'test-results/library-empty.png' });
    // Stub only the native file picker; the renderer and import/playback paths stay real.
    await app.evaluate(({ dialog }, files) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files }); }, [f.mkv, f.audio]);
    await page.getByRole('button', { name: 'Open files', exact: true }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.2);
    await expect(page.locator('video')).toHaveAttribute('data-buffer-complete', 'true');
    expect(await page.locator('video').evaluate(v => v.src.startsWith('blob:'))).toBe(true);
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await page.waitForTimeout(450); // a Back right after leaving the player is ignored
    await page.getByRole('button', { name: 'Close details' }).click();
    await expect(page.getByRole('button', { name: 'Open Northbound', exact: true })).toBeVisible();
    await page.screenshot({ path: 'test-results/library-filled.png' });
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.locator('.detail-actions').getByRole('button', { name: /^(Play now|Resume .+)$/ }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.2);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    const seekBounds = await page.locator('#seek').boundingBox();
    await page.locator('#seek').hover({ position: { x: seekBounds.width / 2, y: seekBounds.height / 2 } });
    await expect(page.getByRole('tooltip', { name: 'Seek preview' })).toBeVisible();
    await expect(page.locator('#seek-preview-time')).toHaveText(/^0:0[56]\.\d$/);
    await expect(page.locator('#seek-preview-image')).toBeVisible({ timeout: 15000 });
    await page.screenshot({ path: 'test-results/seek-preview.png' });
    await page.getByRole('button', { name: 'Fullscreen (F)', exact: true }).click();
    await expect(page.locator('body')).toHaveClass(/fullscreen/);
    await expect(page.locator('.titlebar')).toBeHidden(); await expect(page.locator('#queue')).toBeHidden();
    const geometry = await page.locator('.stage').evaluate(el => ({ width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height, viewportWidth: innerWidth, viewportHeight: innerHeight }));
    expect(geometry.width).toBe(geometry.viewportWidth); expect(geometry.height).toBe(geometry.viewportHeight);
    await page.screenshot({ path: 'test-results/fullscreen.png' });
    await page.keyboard.press('Escape'); await expect(page.locator('body')).not.toHaveClass(/fullscreen/);
    await expect(page.locator('.titlebar')).toBeVisible(); await expect(page.locator('#queue')).toBeHidden();
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    // Playback info sits in the settings menu with quality, speed, the sleep timer and chapters.
    await page.getByRole('button', { name: 'Playback settings', exact: true }).click();
    await page.getByRole('button', { name: /^Playback info Transcode/ }).click();
    await expect(page.getByText(/Video is encoded from the exact start time/)).toBeVisible();
    await page.getByRole('button', { name: 'Close playback settings' }).click();
    await page.getByRole('button', { name: 'Audio and subtitles', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Audio', exact: true })).toBeVisible();
    await expect(page.locator('[data-audio="1"] strong')).toHaveText('English');
    await expect(page.locator('[data-audio="1"] .track-title')).toHaveText('Original mix');
    await expect(page.locator('[data-audio="2"] strong')).toHaveText('Polish');
    await page.locator('[data-subtitle="3"]').click();
    await expect.poll(() => page.locator('video').evaluate(v => v.textTracks[0]?.cues?.length || 0)).toBeGreaterThan(0);
    await page.screenshot({ path: 'test-results/player-tracks.png' });
    await page.locator('[data-audio="2"]').click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    await page.getByRole('button', { name: /^Timing & style/ }).click();
    await page.locator('[data-action="delay-up"]').click();
    await expect(page.locator('.delay-controls output')).toHaveText('+0.1 s');
    await page.getByRole('button', { name: 'Close audio and subtitles' }).click();
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.paused)).toBe(true);
    await page.locator('#seek').evaluate(el => { el.value = '6'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    await expect(page.locator('#position')).toHaveText('0:06');
    // Elapsed and total sit together on the left; time left is on the right.
    await expect(page.locator('.time-pair')).toHaveText('0:06/0:12');
    await expect(page.locator('#remaining')).toHaveText('-0:06');
    // Volume boosts past 100% through a Web Audio gain stage; the CORS-mode stream must keep playing.
    await page.locator('#volume').evaluate(el => { el.value = '1.4'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await expect(page.locator('#volume-value')).toHaveText('140%');
    await expect(page.locator('#volume-value')).toHaveClass(/boosted/);
    expect(await page.locator('video').evaluate(v => ({ volume: v.volume, error: v.error }))).toEqual({ volume: 1, error: null });
    await expect.poll(async () => (await page.evaluate(() => window.matro.load())).preferences.volume).toBe(1.4);
    await page.keyboard.press('ArrowUp'); await expect(page.locator('#volume-value')).toHaveText('145%');
    await page.locator('#volume').evaluate(el => { el.value = '.5'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await expect(page.locator('#volume-value')).toHaveText('50%');
    expect(await page.locator('video').evaluate(v => v.volume)).toBe(.5);
    await page.getByRole('button', { name: 'Up next', exact: true }).click();
    await expect(page.locator('#queue')).toBeVisible();
    await page.getByRole('button', { name: 'Up next', exact: true }).click();
    await expect(page.locator('#queue')).toBeHidden();
    // Up next left open does not reopen the next time playback starts from the library.
    await page.getByRole('button', { name: 'Up next', exact: true }).click();
    await expect(page.locator('#queue')).toBeVisible();
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await page.waitForTimeout(450); // a Back right after leaving the player is ignored
    await page.getByRole('button', { name: 'Close details' }).click();
    await expect(page.getByRole('heading', { name: 'Continue watching' })).toBeVisible();
    await page.locator('.continue-card .cw').first().click();
    await expect(page.locator('.stage')).toBeVisible(); await expect(page.locator('#queue')).toBeHidden();
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await expect(page.getByRole('heading', { name: 'Continue watching' })).toBeVisible();
    await app.close();
    app = await electron.launch(launch); page = await app.firstWindow();
    await expect(page.getByRole('button', { name: 'Resume watching', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.getByRole('searchbox', { name: 'Search library' }).fill('Evening');
    await expect(page.getByRole('button', { name: 'Open Evening', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open Northbound', exact: true })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await app.close(); }
});

test('bitmap subtitle selection, delay, and Off reload video while keeping pause state', async () => {
  const files = await bitmapFixture(); const profile = path.resolve(__dirname, '../.test-media', `bitmap-profile-${Date.now()}`); await fs.mkdir(profile, { recursive: true });
  const app = await electron.launch(launchOptions(profile)); const page = await app.firstWindow();
  try {
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, files.pgs);
    await page.getByRole('button', { name: 'Open files', exact: true }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.2);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await page.getByRole('button', { name: 'Audio and subtitles', exact: true }).click();
    await expect(page.locator('[data-subtitle="1"]')).toBeEnabled();
    let source = await page.locator('video').getAttribute('src');
    await page.locator('[data-subtitle="1"]').click();
    await expect(page.locator('video')).not.toHaveAttribute('src', source);
    await expect.poll(() => page.locator('video').evaluate(v => v.readyState)).toBeGreaterThanOrEqual(2);
    await expect(page.locator('[data-subtitle="1"]')).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: /^Timing & style/ }).click();
    await expect(page.locator('#sub-size')).toBeDisabled();
    expect(await page.locator('video').evaluate(v => v.paused)).toBe(true);
    source = await page.locator('video').getAttribute('src');
    await page.locator('[data-action="delay-up"]').click(); await expect(page.locator('video')).not.toHaveAttribute('src', source);
    await expect(page.locator('.delay-controls output')).toHaveText('+0.1 s');
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    source = await page.locator('video').getAttribute('src');
    await page.locator('[data-subtitle="off"]').click(); await expect(page.locator('video')).not.toHaveAttribute('src', source);
    await page.getByRole('button', { name: /^Timing & style/ }).click();
    await expect(page.locator('#sub-size')).toBeEnabled();
    expect(await page.locator('video').evaluate(v => v.paused)).toBe(true);
  } finally { await app.close(); }
});

test('show tracking, early progress, completion, season groups, skip markers and track choices persist', async () => {
  const f = await fixtures();
  const { run, ffmpeg } = require('../packages/core/desktop/media.cjs');
  const second = path.join(f.dir, 'Northbound.S01E04.Second.mkv');
  const third = path.join(f.dir, 'Northbound.S02E01.Third.mkv');
  await run(ffmpeg, ['-y', '-v', 'error', '-i', f.mkv, '-map', '0:v', '-map', '0:s', '-map', '0:a:0', '-map', '0:a:1', '-c', 'copy', second]);
  await fs.copyFile(second, third);
  const profile = path.join(f.dir, `tracking-profile-${Date.now()}`); await fs.mkdir(profile, { recursive: true });
  const launch = launchOptions(profile);
  let app = await electron.launch(launch), page = await app.firstWindow();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const seekTo = async value => {
    await page.locator('#seek').evaluate((el, time) => { el.value = time; el.dispatchEvent(new Event('change', { bubbles: true })); }, String(value));
    await expect(page.locator('#position')).toHaveText(`0:0${value}`);
    await expect.poll(() => page.locator('video').evaluate(v => v.readyState)).toBeGreaterThanOrEqual(2);
  };
  try {
    await app.evaluate(({ dialog }, files) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files }); }, [f.mkv, second, third]);
    await page.getByRole('button', { name: 'Open files', exact: true }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await seekTo(3);
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await page.waitForTimeout(450); // a Back right after leaving the player is ignored
    await page.getByRole('button', { name: 'Close details' }).click();
    await expect(page.locator('.continue-card')).toHaveCount(1);
    let state = await page.evaluate(() => window.matro.load());
    const [one, two, three] = state.items;
    expect(state.progress[one.id].position).toBeGreaterThanOrEqual(3);
    await page.locator('.continue-card [data-play]').click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await page.getByRole('button', { name: 'Audio and subtitles', exact: true }).click();
    await page.locator('[data-audio="2"]').click();
    await expect.poll(() => page.locator('video').evaluate(v => v.readyState)).toBeGreaterThanOrEqual(2);
    await page.locator('[data-subtitle="3"]').click();
    // Skip segments has its own panel; opening it replaces Audio and subtitles.
    await page.getByRole('button', { name: 'Skip segment settings', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Audio', exact: true })).toHaveCount(0);
    // Anchor the marker explicitly; startup/track changes can advance playback
    // beyond four seconds before the earlier Pause click lands.
    await seekTo(3);
    await page.getByRole('button', { name: 'Mark intro start', exact: true }).click();
    await seekTo(7);
    await page.getByRole('button', { name: 'Save end here', exact: true }).click();
    await page.getByRole('button', { name: 'Close skip segments' }).click();
    await seekTo(4);
    await expect(page.getByRole('button', { name: 'Skip intro', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Skip intro', exact: true }).click();
    await expect(page.locator('#position')).toHaveText('0:07');
    await page.getByRole('button', { name: 'Mark watched', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Mark unwatched', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Next episode' }).click();
    await expect(page.locator('.player-heading h1')).toHaveText('Second');
    await expect(page.locator('.player-heading p')).toHaveText('Northbound · S1 E4');
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await page.getByRole('button', { name: 'Audio and subtitles', exact: true }).click();
    // Both selected tracks moved to different stream indexes in the next episode.
    await expect(page.locator('[data-audio="3"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-audio="3"] strong')).toHaveText('Polish');
    await expect(page.locator('[data-subtitle="1"]')).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Close audio and subtitles' }).click();
    await expect(page.locator('#queue .season-heading')).toHaveCount(1);
    await page.screenshot({ path: 'test-results/show-tracking.png' });
    await seekTo(3);
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await page.waitForTimeout(450); // a Back right after leaving the player is ignored
    await page.getByRole('button', { name: 'Close details' }).click();
    await expect(page.locator('.continue-card')).toHaveCount(1);
    await expect(page.locator('.continue-card [data-play]')).toHaveAttribute('data-play', two.id);
    expect((await page.evaluate(() => window.matro.load())).progress[one.id].completed).toBe(true);
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await expect(page.locator('.detail .season-heading')).toHaveCount(2);
    await page.locator(`.episode-row[data-play="${one.id}"]`).click();
    await expect(page.locator('.player-heading h1')).toHaveText('The Long Thaw');
    await expect(page.locator('.player-heading p')).toHaveText('Northbound · S1 E3');
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await seekTo(2);
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await page.waitForTimeout(450); // a Back right after leaving the player is ignored
    await page.getByRole('button', { name: 'Close details' }).click();
    // Rewatching a completed title starts a new resumable session.
    await expect(page.locator('.continue-card [data-play]')).toHaveAttribute('data-play', one.id);
    await page.getByRole('button', { name: 'Remove Northbound from Continue watching' }).click();
    await expect(page.locator('.continue-card')).toHaveCount(0);
    await app.close();
    app = await electron.launch(launch); page = await app.firstWindow();
    await expect(page.getByRole('button', { name: 'Open Northbound', exact: true })).toBeVisible();
    await expect(page.locator('.continue-card')).toHaveCount(0);
    state = await page.evaluate(() => window.matro.load());
    expect(state.progress[one.id].completed).toBe(false);
    expect(state.progress[one.id].position).toBeCloseTo(2, 1);
    expect(state.markers[one.id].some(s => s.type === 'intro' && s.source === 'manual')).toBe(true);
    expect(state.preferences.tracks[one.group].subtitle.language).toBe('eng');
    expect(errors).toEqual([]);
  } finally { await app.close(); }
});

test('show Up next lists remaining episodes by season, autoplays next episode, and stays hidden for movies', async () => {
  const f = await fixtures();
  const second = path.join(f.dir, 'Northbound.S01E04.Queue.mkv'), last = path.join(f.dir, 'Northbound.S02E01.Queue.mkv');
  const other = path.join(f.dir, 'Elsewhere.S01E01.Queue.mkv'), movie = path.join(f.dir, 'QueueMovie.mkv'), arriving = path.join(f.dir, 'Northbound.S01E05.Arrival.mkv');
  for (const file of [second, last, other, movie, arriving]) await fs.copyFile(f.mkv, file);
  const items = [f.mkv, second, last, other, movie].map(file => describe(file));
  const profile = path.join(f.dir, `up-next-profile-${Date.now()}`); await fs.mkdir(profile, { recursive: true });
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, folders: [], items, progress: {}, preferences: { autoplay: true, volume: .3 } }));
  const app = await electron.launch(launchOptions(profile)), page = await app.firstWindow();
  try {
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await expect(page.locator('[data-enqueue], [data-enqueue-show], [data-action="title-lists"]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    await page.getByRole('button', { name: 'Up next', exact: true }).click();
    await expect(page.locator('#queue')).toBeVisible();
    await expect(page.locator('#queue h2')).toHaveText('Up next');
    // Up next runs the player's full height: its top is in view at a short and a tall window, 24px from each edge.
    for (const size of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }]) {
      await page.setViewportSize(size);
      await expect.poll(() => page.locator('#queue').evaluate(el => { const r = el.getBoundingClientRect(); return [Math.round(r.top), Math.round(innerHeight - r.bottom)]; })).toEqual([24, 24]);
    }
    await expect(page.locator('#queue .season-heading')).toHaveText(['Northbound · Season 1', 'Northbound · Season 2']);
    await expect(page.locator('#queue .queue-row')).toHaveCount(2);
    await expect(page.locator('#queue .qplay')).toHaveCount(2);
    expect(await narrowRows(page)).toEqual([]);
    await expect(page.locator('#queue [data-remove-queue]')).toHaveCount(0);
    // A download that lands during playback joins Up next in place: the count and rows update, and focus stays on the same
    // episode's button although a row was inserted before it. Taking it away again restores the list.
    const send = list => app.evaluate(({ BrowserWindow }, items) => BrowserWindow.getAllWindows()[0].webContents.send('library:downloads', { items }), list);
    const known = (await page.evaluate(() => window.matro.load())).items, lastMark = page.locator('#queue [data-complete]').last();
    const lastId = await lastMark.getAttribute('data-complete');
    await lastMark.focus();
    await page.evaluate(() => { window.queueRows = [...document.querySelectorAll('#queue .queue-row')]; });
    await send([...known, describe(arriving)]);
    await expect(page.locator('#queue .queue-row')).toHaveCount(3);
    await expect(page.locator('#queue .queue-header p')).toHaveText('3 episodes');
    await expect(page.locator('#queue .qplay').nth(1)).toHaveAccessibleName(/S01E05/);
    expect(await page.evaluate(() => document.activeElement?.dataset.complete)).toBe(lastId);
    expect(await page.evaluate(() => window.queueRows.every(row => row.isConnected))).toBe(true);
    // Taking away the focused episode moves focus to the episode that takes its place, not to the page.
    await page.locator('#queue [data-complete]').nth(1).focus();
    await send(known);
    await expect(page.locator('#queue .queue-row')).toHaveCount(2);
    expect(await page.evaluate(() => document.activeElement?.dataset.complete)).toBe(lastId);
    // The keyed patch keeps a list that gains a sibling before it (the subtitle filter appearing at the ninth track): the
    // same node, its scroll and its rows.
    expect(await page.evaluate(async () => {
      const { patchInner } = await import('matro://app/morph.js');
      const host = document.createElement('div'), rows = Array.from({ length: 40 }, (_, i) => `<button data-key="r${i}" >${i}</button>`).join('');
      const sheet = new CSSStyleSheet(); sheet.replaceSync('#morph-host #list{height:120px;overflow:auto} #morph-host #list button{display:block;height:30px}');
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]; host.id = 'morph-host';
      host.innerHTML = `<h4>Subtitles</h4><div id="list">${rows}</div>`; document.body.append(host);
      const list = host.querySelector('#list'), row = list.children[20]; list.scrollTop = 400;
      patchInner(host, `<h4>Subtitles</h4><label><input id="filter"></label><div id="list">${rows}</div>`);
      const kept = host.querySelector('#list') === list && list.scrollTop === 400 && list.children[20] === row && !!host.querySelector('#filter');
      // A key repeated by mistake keeps the first node and drops the stale copy.
      host.innerHTML = '<i data-key="a">1</i><i data-key="a">2</i><i data-key="b">3</i>'; const first = host.firstChild;
      patchInner(host, '<i data-key="a">x</i><i data-key="b">y</i>');
      const deduped = host.textContent === 'xy' && host.firstChild === first;
      host.remove(); document.adoptedStyleSheets = document.adoptedStyleSheets.filter(item => item !== sheet); return kept && deduped;
    })).toBe(true);
    await page.getByRole('button', { name: 'Next episode', exact: true }).click();
    await expect(page.locator('.player-heading p')).toHaveText('Northbound · S1 E4');
    await expect(page.locator('#queue .queue-row')).toHaveCount(1);
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await page.locator('video').evaluate(v => {
      v.currentTime = v.duration - .02;
      v.dispatchEvent(new Event('ended'));
    });
    await expect(page.locator('.player-heading p')).toHaveText('Northbound · S2 E1');
    await expect(page.locator('#queue .queue-row')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Next episode', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await page.waitForTimeout(450); // a Back right after leaving the player is ignored
    await page.getByRole('button', { name: 'Close details' }).click();
    await page.getByRole('button', { name: 'Open QueueMovie', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await expect(page.locator('.player-heading h1')).toHaveText('QueueMovie');
    await expect(page.locator('[data-action="queue"]')).toHaveCount(0);
    await expect(page.locator('#queue')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Previous episode', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Next episode', exact: true })).toBeDisabled();
  } finally { await app.close(); }
});

test('automatic markers retry empty results, appear in UI and skip real intro/outro', async () => {
  const { run, ffmpeg } = require('../packages/core/desktop/media.cjs');
  const folder = path.resolve('.test-media', `auto-ui-${Date.now()}`); await fs.mkdir(folder, { recursive: true });
  const first = path.join(folder, 'Detected.S01E01.mp4'), second = path.join(folder, 'Detected.S01E02.mp4');
  for (const [file, brightness] of [[first, 0], [second, .025]]) {
    await run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=10:d=25', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=10:d=40', '-f', 'lavfi', '-i', 'testsrc=s=160x90:r=10:d=25', '-filter_complex', `[0:v]eq=brightness=${brightness}[intro];[intro][1:v][2:v]concat=n=3:v=1:a=0,format=yuv420p[out]`, '-map', '[out]', '-c:v', 'libx264', '-preset', 'ultrafast', file]);
  }
  const items = [first, second].map(file => describe(file)), profile = path.join(folder, 'profile'); await fs.mkdir(profile);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, folders: [], items, queue: [], progress: {}, markers: { [items[0].id]: [] }, preferences: { autoplay: false, volume: .3 } }));
  const app = await electron.launch(launchOptions(profile)), page = await app.firstWindow();
  try {
    await page.getByRole('button', { name: 'Open Detected', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect.poll(async () => (await page.evaluate(() => window.matro.load())).markers[items[0].id]?.filter(s => s.source === 'automatic').length || 0).toBeGreaterThanOrEqual(2);
    for (const type of ['intro', 'outro']) {
      const state = await page.evaluate(() => window.matro.load());
      const marker = state.markers[items[0].id].find(s => s.type === type);
      expect(marker).toBeTruthy();
      await page.locator('#seek').evaluate((el, time) => { el.value = time; el.dispatchEvent(new Event('change', { bubbles: true })); }, marker.start + 2);
      const skip = page.getByRole('button', { name: `Skip ${type}`, exact: true });
      await expect(skip).toBeVisible(); await skip.click();
      await expect.poll(() => page.locator('#seek').inputValue().then(Number)).toBeGreaterThanOrEqual(Math.min(89.8, marker.end - .2));
    }
    await page.getByRole('button', { name: 'Skip segment settings', exact: true }).click();
    await expect(page.locator('.marker-row')).toHaveCount(2);
  } finally { await app.close(); }
});

test('idle scanning prioritizes Continue watching, saves markers and resumes after restart', async () => {
  const { run, ffmpeg } = require('../packages/core/desktop/media.cjs');
  const folder = path.resolve('.test-media', `idle-scan-${Date.now()}`); await fs.mkdir(folder, { recursive: true });
  const first = path.join(folder, 'Watching.S01E01.mp4'), second = path.join(folder, 'Watching.S01E02.mp4');
  await run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=5:d=90', '-c:v', 'libx264', '-preset', 'ultrafast', first]);
  await run(ffmpeg, ['-y', '-v', 'error', '-i', first, '-vf', 'eq=brightness=0.025', '-c:v', 'libx264', '-preset', 'ultrafast', second]);
  const others = [1, 2].map(n => path.join(folder, `Aardvark.S01E0${n}.mp4`));
  for (const file of others) await fs.copyFile(first, file);
  const items = [...others, first, second].map(file => describe(file)), resume = items[3];
  const profile = path.join(folder, 'profile'); await fs.mkdir(profile);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, folders: [], items, queue: [], progress: { [resume.id]: { position: 3, duration: 90, updated: Date.now() } }, preferences: { autoplay: false, volume: .3 } }));
  const launch = launchOptions(profile); let app = await electron.launch(launch), page = await app.firstWindow();
  try {
    await page.evaluate(() => { window.scanStarts = []; window.matro.onSegments(update => { if (update.stage === 'started' && update.mode === 'quick') window.scanStarts.push(update.id); }); });
    await expect(page.locator('video')).toHaveCount(0);
    // Continue watching shows the frame one second before where playback stopped.
    await expect(page.locator(`.cw-art[data-frame="${resume.id}"]`)).toHaveAttribute('data-time', '2');
    await expect(page.locator(`.cw-art[data-frame="${resume.id}"] img`)).toHaveCount(1, { timeout: 15000 });
    await expect.poll(async () => { const s = await page.evaluate(() => window.matro.load()); return items.every(i => s.segmentScans?.[i.id]?.quick); }, { timeout: 15000 }).toBe(true);
    expect((await page.evaluate(() => window.scanStarts))[0]).toBe(resume.id);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.locator('#scanner-status')).toContainText('episodes ready');
    await page.keyboard.press('Escape');
    const state = await page.evaluate(() => window.matro.load());
    expect(state.markers[resume.id].some(s => s.type === 'intro')).toBe(true);
    // An old renderer save cannot erase matches prepared in the background.
    await page.evaluate(id => window.matro.save({ markers: { [id]: [] } }), resume.id);
    expect((await page.evaluate(() => window.matro.load())).markers[resume.id].length).toBeGreaterThan(0);
    await expect.poll(async () => { const s = await page.evaluate(() => window.matro.load()); return items.every(i => s.segmentScans?.[i.id]?.full); }, { timeout: 15000 }).toBe(true);
    const marker = (await page.evaluate(() => window.matro.load())).markers[resume.id][0];
    await page.evaluate(({ id, marker }) => window.matro.removeMarker({ id, marker }), { id: resume.id, marker });
    await page.screenshot({ path: 'test-results/background-scanner.png' });
    await app.close(); app = await electron.launch(launch); page = await app.firstWindow();
    await expect(page.getByRole('button', { name: 'Open Watching', exact: true })).toBeVisible();
    const restored = await page.evaluate(() => window.matro.load());
    expect(restored.segmentScans[resume.id].full).toBe(true);
    expect(restored.markers[resume.id].some(s => s.type === marker.type && s.start === marker.start && s.end === marker.end)).toBe(false);
    await expect(page.locator('video')).toHaveCount(0);
  } finally { await app.close(); }
});

test('scanner remains active in gentle mode while video keeps playing', async ({}, testInfo) => {
  const f = await fixtures(), second = path.join(f.dir, 'Northbound.S01E04.Gentle.mkv'); await fs.copyFile(f.mkv, second);
  const items = [f.mkv, second].map(file => describe(file)), profile = testInfo.outputPath('profile'); await fs.mkdir(profile, { recursive: true });
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items, folders: [], queue: [], progress: {}, preferences: { autoplay: false, volume: .3, motion: 'off' } }));
  const app = await electron.launch(launchOptions(profile)), page = await app.firstWindow();
  try {
    // Drain startup work before requesting a new scan during playback.
    await expect.poll(() => page.evaluate(() => window.matro.scannerStatus()).then(s => s.complete), { timeout: 15000 }).toBe(true);
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    await expect.poll(() => page.evaluate(() => window.matro.scannerStatus()).then(s => s.playback)).toBe(true);
    const before = await page.locator('video').evaluate(v => v.currentTime);
    // Force fresh work after playback starts and capture even short-lived scans.
    const events = await page.evaluate(async id => {
      const events = [];
      const unsubscribe = window.matro.onSegments(update => {
        if (update.id === id && ['started', 'done'].includes(update.stage)) events.push(update);
      });
      try { await window.matro.segments({ id, force: true }); return events; }
      finally { unsubscribe(); }
    }, items[0].id);
    expect(events.some(e => e.stage === 'started' && e.scanner.playback && e.scanner.running), JSON.stringify(events)).toBe(true);
    expect(events.some(e => e.stage === 'done' && e.scanner.playback)).toBe(true);
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(before + .5);
    expect(await page.locator('video').evaluate(v => v.paused)).toBe(false);
    await page.locator('.stage').hover();
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.paused)).toBe(true);
    await expect.poll(() => page.evaluate(() => window.matro.scannerStatus()).then(s => s.playback)).toBe(false);
  } finally { await app.close(); }
});

test('leaving during an outro marks the episode watched and moves Continue watching on', async () => {
  const f = await fixtures(), next = path.join(f.dir, 'Northbound.S01E04.Outro.mkv'); await fs.copyFile(f.mkv, next);
  const items = [f.mkv, next].map(file => describe(file)), profile = path.join(f.dir, `outro-profile-${Date.now()}`); await fs.mkdir(profile);
  // Outro from 7 s of a 12 s episode: well before the usual end-of-file threshold, so only the outro rule can complete it.
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items, folders: [], queue: [], progress: {}, markers: { [items[0].id]: [{ type: 'outro', start: 7, end: 11, source: 'manual' }] }, preferences: { autoplay: false, volume: .3, motion: 'off' } }));
  const app = await electron.launch(launchOptions(profile)), page = await app.firstWindow();
  try {
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    // Skip ranges are labelled on the seek bar, and hovering inside one names it in the preview.
    await expect(page.locator('.seek-mark i')).toHaveText('Outro');
    await page.screenshot({ path: 'test-results/seek-sections.png' });
    const bounds = await page.locator('#seek').boundingBox();
    await page.locator('#seek').hover({ position: { x: 8 + (bounds.width - 16) * 9 / 12, y: bounds.height / 2 } });
    await expect(page.locator('#seek-preview-section')).toHaveText('Outro');
    await page.locator('#seek').hover({ position: { x: 8 + (bounds.width - 16) * 2 / 12, y: bounds.height / 2 } });
    await expect(page.locator('#seek-preview-section')).toBeHidden();
    await page.locator('#seek').evaluate(el => { el.value = '8'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    await expect(page.locator('#position')).toHaveText('0:08');
    await expect(page.locator('#credits-next')).toBeVisible();
    await expect(page.locator('#credits-next')).toHaveText('Next episode');
    await expect.poll(() => page.locator('video').evaluate(v => v.readyState)).toBeGreaterThanOrEqual(2);
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    expect((await page.evaluate(() => window.matro.load())).progress[items[0].id].completed).toBe(true);
    await expect(page.locator('.continue-card [data-play]')).toHaveAttribute('data-play', items[1].id);
  } finally { await app.close(); }
});

test('show continuation crosses seasons, finds a skipped episode and preserves dismissal', async () => {
  const f = await fixtures();
  const last = path.join(f.dir, 'Northbound.S01E04.Continuation.mkv'), next = path.join(f.dir, 'Northbound.S02E01.Continuation.mkv');
  await Promise.all([fs.copyFile(f.mkv, last), fs.copyFile(f.mkv, next)]);
  const [skipped, seasonEnd, seasonStart] = [f.mkv, last, next].map(file => describe(file));
  const profile = path.join(f.dir, `continuation-profile-${Date.now()}`); await fs.mkdir(profile);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({
    libraryVersion: 2, folders: [], items: [skipped, seasonStart, seasonEnd], queue: [],
    progress: { [seasonEnd.id]: { position: 11.8, duration: 12 } },
    preferences: { autoplay: false, volume: .3, motion: 'off' }
  }));
  const app = await electron.launch(launchOptions(profile)), page = await app.firstWindow();
  const continuePlay = page.locator('.continue-card [data-play]');
  const title = page.getByRole('button', { name: 'Open Northbound', exact: true });
  const detailPlay = page.locator('.detail-actions .primary');
  const state = () => page.evaluate(() => window.matro.load());
  try {
    await expect(continuePlay).toHaveAttribute('data-play', seasonStart.id);
    await expect(page.locator('#show-meta .primary')).toHaveAttribute('data-play', seasonStart.id);
    await title.press('Enter');
    await expect(detailPlay).toHaveAttribute('data-play', seasonStart.id);
    await expect(page.getByRole('tab', { name: /Season 2/ })).toHaveAttribute('aria-selected', 'true');
    await page.locator('[data-season-panel="2"] [data-mark-season]').click();
    await expect(detailPlay).toHaveAttribute('data-play', skipped.id);
    expect((await state()).progress[seasonEnd.id]).toMatchObject({ completed: true, updated: 0 });
    await page.keyboard.press('Escape');
    await expect(continuePlay).toHaveAttribute('data-play', skipped.id);

    await page.getByRole('button', { name: 'Remove Northbound from Continue watching' }).click();
    await expect(continuePlay).toHaveCount(0);
    await page.reload();
    await expect(title).toBeVisible();
    await expect(continuePlay).toHaveCount(0);
    await title.click();
    // Episodes have no watched toggle; the player's Mark watched marks the one playing.
    await detailPlay.click();
    await page.getByRole('button', { name: 'Mark watched', exact: true }).click();
    await expect.poll(async () => (await state()).progress[skipped.id]).toMatchObject({ completed: true, hidden: true });
    await page.getByRole('button', { name: 'Mark unwatched', exact: true }).click();
    await expect.poll(async () => (await state()).progress[skipped.id]).toMatchObject({ completed: false, hidden: true });
    await expect.poll(() => page.locator('video').evaluate(video => video.currentTime)).toBeGreaterThan(.5);
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await page.waitForTimeout(450); // a Back right after leaving the player is ignored
    await page.getByRole('button', { name: 'Close details' }).click();
    await expect(continuePlay).toHaveAttribute('data-play', skipped.id);
    const saved = await state();
    expect(saved.progress[skipped.id]).toMatchObject({ completed: false, hidden: false });
    expect(saved.progress[skipped.id].position).toBeGreaterThan(0);
    expect(saved.progress[seasonEnd.id]).toMatchObject({ completed: true, hidden: true });
    expect(saved.progress[seasonStart.id]).toMatchObject({ completed: true, hidden: true });

    await page.getByRole('button', { name: 'Remove Northbound from Continue watching' }).click();
    await expect(continuePlay).toHaveCount(0);
    const streamURL = /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{64}$/;
    await page.route(streamURL, route => route.abort());
    await title.click();
    await detailPlay.click();
    await expect(page.getByRole('heading', { name: 'Couldn’t play this file.' })).toBeVisible();
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await page.waitForTimeout(450); // a Back right after leaving the player is ignored
    await page.getByRole('button', { name: 'Close details' }).click();
    await expect(title).toBeVisible();
    await expect(continuePlay).toHaveCount(0);
    expect((await state()).progress[skipped.id]).toMatchObject({ position: saved.progress[skipped.id].position, hidden: true });

    await title.click();
    await page.locator(`.episode-row[data-play="${seasonEnd.id}"]`).click();
    await expect(page.getByRole('heading', { name: 'Couldn’t play this file.' })).toBeVisible();
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await page.waitForTimeout(450); // a Back right after leaving the player is ignored
    await page.getByRole('button', { name: 'Close details' }).click();
    expect((await state()).progress[seasonEnd.id]).toMatchObject({ position: 11.8, completed: true, hidden: true });
    await page.unroute(streamURL);

    await page.evaluate(({ id, progress }) => window.matro.save({ progress: { [id]: progress } }), {
      id: skipped.id,
      progress: { position: 11.65, duration: 12, completed: false, hidden: true, updated: Date.now() }
    });
    await page.reload();
    await page.evaluate(() => { HTMLMediaElement.prototype.play = async () => {}; });
    await title.click();
    await detailPlay.click();
    await expect.poll(() => page.locator('video').evaluate(video => video.readyState)).toBeGreaterThanOrEqual(2);
    await expect(page.locator('#position')).toHaveText('0:11');
    expect(await page.locator('video').evaluate(video => video.paused)).toBe(true);
    await page.locator('#seek').evaluate(input => { input.value = '3'; input.dispatchEvent(new Event('change', { bubbles: true })); });
    await expect(page.locator('#position')).toHaveText('0:03');
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await expect(continuePlay).toHaveCount(0);
    expect((await state()).progress[skipped.id]).toMatchObject({ position: 3, completed: false, hidden: true });
  } finally { await app.close(); }
});

test('subtitles stay right after seeks and 5-second skips, paused or playing', async () => {
  const f = await fixtures(), items = [describe(f.mkv)], profile = path.join(f.dir, `subtitle-seek-profile-${Date.now()}`); await fs.mkdir(profile);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items, folders: [], queue: [], progress: {}, preferences: { autoplay: false, volume: .3, motion: 'off' } }));
  const app = await electron.launch(launchOptions(profile)), page = await app.firstWindow();
  const active = () => page.locator('video').evaluate(v => [...(v.textTracks[0]?.activeCues || [])].map(c => c.text).join('|'));
  try {
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.3);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await page.getByRole('button', { name: 'Audio and subtitles', exact: true }).click();
    await page.locator('[data-subtitle="3"]').click();
    await expect.poll(active).toBe('A place for your collection.');
    await page.getByRole('button', { name: /^Timing & style/ }).click();
    const caption = page.locator('#subtitle-caption'), top = page.getByRole('button', { name: 'Top', exact: true });
    await expect(caption).toHaveText('A place for your collection.');
    const bottom = await caption.boundingBox();
    await top.press('Enter');
    await expect(top).toHaveAttribute('aria-pressed', 'true');
    const upper = await caption.boundingBox(), heading = await page.locator('.player-heading').boundingBox();
    expect(upper.y).toBeLessThan(bottom.y);
    expect(upper.y).toBeGreaterThanOrEqual(heading.y + heading.height);
    const horizontal = page.getByRole('slider', { name: 'Horizontal subtitle position' });
    await horizontal.press('End');
    await expect(horizontal).toHaveValue('100');
    expect((await caption.boundingBox()).x).toBeGreaterThan(upper.x);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('matro.subtitlePosition')))).toEqual({ x: 100, y: 0 });
    await page.getByRole('button', { name: 'Reset position' }).press('Enter');
    await expect(horizontal).toHaveValue('50');
    const timeline = await page.locator('.timeline').boundingBox(), reset = await caption.boundingBox();
    expect(reset.y + reset.height).toBeLessThanOrEqual(timeline.y);
    await page.getByRole('button', { name: 'Close audio and subtitles' }).click();
    // Paused: a seek that restarts the stream must show the line for the new moment without pressing play.
    await page.locator('#seek').evaluate(el => { el.value = '6'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    await expect.poll(active).toBe('Subtitles after a seek.');
    await page.getByRole('button', { name: 'Back 5 seconds' }).click();
    await expect.poll(active).toBe('A place for your collection.');
    // Playing: after a forward skip only the current line shows, not the one that ended before the jump.
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await page.getByRole('button', { name: 'Forward 5 seconds' }).click();
    await expect.poll(active).toBe('Subtitles after a seek.');
  } finally { await app.close(); }
});

test('a seek while paused is saved, including one right after another', async () => {
  const f = await fixtures(), items = [describe(f.mkv)], profile = path.join(f.dir, `paused-seek-profile-${Date.now()}`); await fs.mkdir(profile);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items, folders: [], queue: [], progress: {}, preferences: { autoplay: false, volume: .3, motion: 'off' } }));
  const app = await electron.launch(launchOptions(profile)), page = await app.firstWindow();
  const saved = async () => Object.values(JSON.parse(await fs.readFile(path.join(profile, 'library.json'), 'utf8')).progress)[0]?.position ?? 0;
  try {
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.3);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await page.locator('#seek').evaluate(el => { el.value = '8'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    await expect.poll(saved, { timeout: 4000 }).toBeGreaterThan(7.5);
    // The throttle must not swallow the last change: a second seek right after the first is saved too.
    await page.locator('#seek').evaluate(el => { el.value = '3'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    await expect.poll(saved, { timeout: 4000 }).toBeLessThan(3.5);
  } finally { await app.close(); }
});

test('opening and closing a title by mouse leaves no focus ring, by keyboard keeps focus in place', async () => {
  const f = await fixtures(), items = [describe(f.mkv)], profile = path.join(f.dir, `focus-profile-${Date.now()}`); await fs.mkdir(profile);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items, folders: [], queue: [], progress: {}, preferences: { autoplay: false, volume: .3, motion: 'off' } }));
  const app = await electron.launch(launchOptions(profile)), page = await app.firstWindow();
  const ringed = () => page.evaluate(() => document.querySelector(':focus-visible')?.className || null);
  const card = page.getByRole('button', { name: 'Open Northbound', exact: true });
  try {
    await card.click();
    await expect(page.locator('.dock-back')).toBeVisible();
    expect(await ringed()).toBeNull();
    await page.locator('.dock-back').click();
    await expect(page.locator('#detail-overlay')).toHaveCount(0);
    expect(await ringed()).toBeNull();
    // Keyboard: Enter opens the title and focus lands on Back, Escape returns it to the card, both without a ring.
    await card.focus(); await page.keyboard.press('Enter');
    await expect(page.locator('.dock-back')).toBeFocused();
    expect(await ringed()).toBeNull();
    await page.keyboard.press('Escape');
    await expect(page.locator('#detail-overlay')).toHaveCount(0);
    await expect(card).toBeFocused();
    expect(await ringed()).toBeNull();
    // Tab still shows the ring on whatever it lands on.
    await page.keyboard.press('Tab');
    expect(await ringed()).not.toBeNull();
  } finally { await app.close(); }
});

test('any file can be picked as a show prelude and plays first', async () => {
  const f = await fixtures();
  const root = path.resolve(__dirname, '../.test-media', `prelude-${Date.now()}`), show = path.join(root, 'Shows', 'Northbound');
  await fs.mkdir(show, { recursive: true });
  for (const episode of [1, 2]) await fs.copyFile(f.mkv, path.join(show, `Northbound.S01E0${episode}.mkv`));
  const prelude = path.join(root, 'Elsewhere', 'random clip_final.mkv'); await fs.mkdir(path.dirname(prelude), { recursive: true }); await fs.copyFile(f.mkv, prelude);
  const profile = path.join(root, 'profile'); await fs.mkdir(profile);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, folders: [], items: [], queue: [], progress: {}, preferences: { autoplay: false, volume: .3, motion: 'off' } }));
  const app = await electron.launch(launchOptions(profile)), page = await app.firstWindow();
  try {
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, path.join(root, 'Shows'));
    await page.getByRole('button', { name: 'Add folder', exact: true }).click();
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).first().click();
    await expect(page.locator('.episode-row')).toHaveCount(2);
    // The picker accepts a file with any name from anywhere; cancelling changes nothing.
    await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }); });
    await page.getByRole('button', { name: 'Add prelude…', exact: true }).click();
    await expect(page.locator('.episode-row')).toHaveCount(2);
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, prelude);
    await page.getByRole('button', { name: 'Add prelude…', exact: true }).click();
    await expect(page.locator('.episode-row')).toHaveCount(3);
    await expect(page.locator('.episode-code').first()).toHaveText('Prelude');
    await page.screenshot({ path: 'test-results/prelude.png' });
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await expect(page.locator('.player-heading p')).toHaveText('Northbound · Prelude');
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await page.waitForTimeout(450); // a Back right after leaving the player is ignored
    await page.getByRole('button', { name: 'Close details' }).click();
    // A rescan keeps the pick; removing it drops the outside file from the show again.
    await page.getByRole('button', { name: 'Folders', exact: true }).click();
    await page.getByRole('button', { name: 'Rescan folders', exact: true }).click();
    await expect.poll(async () => (await page.evaluate(() => window.matro.load())).items.filter(i => i.prelude).length).toBe(1);
    await page.getByRole('button', { name: 'Shows 1', exact: true }).click();
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).first().click();
    await page.getByRole('button', { name: 'Remove prelude', exact: true }).click();
    await expect(page.locator('.episode-row')).toHaveCount(2);
    await expect(page.locator('.episode-code').first()).toHaveText('S1 E1');
  } finally { await app.close(); }
});

test('position is saved when leaving right after a seek and when the window is closed', async () => {
  const f = await fixtures(), item = describe(f.mkv), profile = path.join(f.dir, `exit-profile-${Date.now()}`); await fs.mkdir(profile);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items: [item], folders: [], queue: [], progress: {}, preferences: { autoplay: false, volume: .3, motion: 'off' } }));
  const launch = launchOptions(profile); let app = await electron.launch(launch), page = await app.firstWindow();
  const saved = async () => (await page.evaluate(() => window.matro.load())).progress[item.id]?.position || 0;
  try {
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    // Leave while the stream for the seek target is still starting.
    await page.locator('#seek').evaluate(el => { el.value = '9'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await page.waitForTimeout(450); // a Back right after leaving the player is ignored
    await page.getByRole('button', { name: 'Close details' }).click();
    expect(await saved()).toBeGreaterThanOrEqual(9);
    // Closing the window (title bar, Alt+F4) flushes the latest position before quitting.
    await page.getByRole('button', { name: /^(Resume watching|Play)$/ }).first().click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    await page.locator('#seek').evaluate(el => { el.value = '4'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    await expect(page.locator('#position')).toHaveText(/^0:0[4-9]$/);
    const closed = app.waitForEvent('close');
    await page.evaluate(() => { void window.matro.window('close'); });
    await closed;
    app = await electron.launch(launch); page = await app.firstWindow();
    await expect(page.getByRole('heading', { name: 'Continue watching' })).toBeVisible();
    const position = await saved(); expect(position).toBeGreaterThanOrEqual(4); expect(position).toBeLessThan(9);
  } finally { await app.close(); }
});

test('one click anywhere on the picture pauses, even under the visible control gradients', async () => {
  const f = await fixtures(), item = describe(f.mkv), profile = path.join(f.dir, `click-profile-${Date.now()}`); await fs.mkdir(profile);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items: [item], folders: [], queue: [], progress: {}, preferences: { autoplay: false, volume: .3, motion: 'off' } }));
  const app = await electron.launch(launchOptions(profile)), page = await app.firstWindow();
  try {
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    const stage = await page.locator('.stage').boundingBox(), x = stage.x + stage.width / 2;
    // Just below the title (inside the top gradient), then just above the seek bar (inside the bottom gradient).
    for (const y of [stage.y + 120, stage.y + stage.height - 150]) {
      await page.mouse.move(x, y); await expect(page.locator('.stage')).not.toHaveClass(/idle/);
      await page.mouse.click(x, y);
      await expect.poll(() => page.locator('video').evaluate(v => v.paused)).toBe(true);
      await page.waitForTimeout(400); // clear the double-click window, so the next click is not read as fullscreen
      await page.mouse.click(x, y);
      await expect.poll(() => page.locator('video').evaluate(v => v.paused)).toBe(false);
      await page.waitForTimeout(400);
    }
  } finally { await app.close(); }
});

test('a loaded subtitle file is copied next to the video and offered again next time', async () => {
  const f = await fixtures(), folder = path.join(f.dir, `sidecar-${Date.now()}`); await fs.mkdir(folder);
  const video = path.join(folder, 'Northbound.S01E03.The.Long.Thaw.mkv'); await fs.copyFile(f.mkv, video);
  const item = describe(video), profile = path.join(folder, 'profile'); await fs.mkdir(profile);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items: [item], folders: [], queue: [], progress: {}, preferences: { autoplay: false, volume: .3, motion: 'off' } }));
  const launch = launchOptions(profile); let app = await electron.launch(launch), page = await app.firstWindow();
  try {
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    await page.getByRole('button', { name: 'Audio and subtitles', exact: true }).click();
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, f.sub);
    await page.getByRole('button', { name: 'Load subtitle file…', exact: true }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.textTracks[0]?.cues?.length || 0)).toBeGreaterThan(0);
    await expect(page.locator('[data-subtitle="10000"]')).toHaveAttribute('aria-pressed', 'true');
    expect(await fs.readFile(path.join(folder, 'Northbound.S01E03.The.Long.Thaw.srt'), 'utf8')).toBe(await fs.readFile(f.sub, 'utf8'));
    await app.close(); app = await electron.launch(launch); page = await app.firstWindow();
    await page.getByRole('button', { name: 'Resume watching', exact: true }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.textTracks[0]?.cues?.length || 0)).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Audio and subtitles', exact: true }).click();
    await expect(page.locator('[data-subtitle="10000"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-subtitle="10000"] small')).toContainText('File next to video');
    await page.getByRole('button', { name: /^Timing & style/ }).click();
    // Subtitle look: size, font, background and text style are one global preference applied through CSS variables.
    await page.locator('#sub-size').evaluate(el => { el.value = '1.5'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await expect(page.locator('.sub-style-row output')).toHaveText('150%');
    for (const choice of ['font:serif', 'background:solid', 'bold:on', 'edge:outline']) await page.locator(`[data-sub-style="${choice}"]`).click();
    await expect(page.locator('[data-sub-style="bold:on"]')).toHaveAttribute('aria-pressed', 'true');
    const vars = await page.locator('#subtitle-caption').evaluate(caption => ['--cue-scale', '--cue-font', '--cue-bg', '--cue-weight', '--cue-shadow'].map(name => getComputedStyle(caption).getPropertyValue(name)));
    expect(vars[0]).toBe('1.5'); expect(vars[1]).toContain('Georgia'); expect(vars[2]).toBe('rgb(0 0 0 / 1)'); expect(vars[3]).toBe('700'); expect(vars[4]).toContain('#000');
    await page.screenshot({ path: 'test-results/subtitle-panel.png' });
    await page.getByRole('button', { name: 'Close audio and subtitles' }).click();
    await page.screenshot({ path: 'test-results/subtitle-style.png' });
    await expect.poll(async () => (await page.evaluate(() => window.matro.load())).preferences.subtitles).toEqual({ size: 1.5, font: 'serif', background: 'solid', bold: true, italic: false, edge: 'outline' });
  } finally { await app.close(); }
});

test('the next episode is preloaded near the end and starts without waiting', async () => {
  const f = await fixtures(), folder = path.join(f.dir, `preload-${Date.now()}`); await fs.mkdir(folder);
  const files = [1, 2].map(n => path.join(folder, `Northbound.S01E0${n}.mkv`)); for (const file of files) await fs.copyFile(f.mkv, file);
  const items = files.map(file => describe(file)), profile = path.join(folder, 'profile'); await fs.mkdir(profile);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items, folders: [], queue: [], progress: {}, preferences: { autoplay: true, volume: .3, motion: 'off' } }));
  const app = await electron.launch(launchOptions(profile)), page = await app.firstWindow();
  try {
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await expect(page.locator('.player-heading p')).toHaveText('Northbound · S1 E1');
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    await page.locator('#seek').evaluate(el => { el.value = '9'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    // Autoplay moves on to episode 2 on the stream that was already buffering.
    await expect(page.locator('.player-heading p')).toHaveText('Northbound · S1 E2', { timeout: 15000 });
    const adopted = await page.locator('video').getAttribute('data-preloaded');
    expect(Number(adopted)).toBeGreaterThanOrEqual(2);
    const started = Date.now();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime), { intervals: [50] }).toBeGreaterThan(.1);
    expect(Date.now() - started).toBeLessThan(1500);
    await expect(page.locator('#position')).toHaveText(/^0:0\d$/);
    expect(await page.locator('video').evaluate(v => ({ paused: v.paused, error: v.error }))).toEqual({ paused: false, error: null });
    // Opening the preload stream must not cut the playing episode short: episode 1 ran to its end.
    const first = (await page.evaluate(() => window.matro.load())).progress[items[0].id];
    expect(first.completed).toBe(true); expect(first.position).toBeGreaterThan(11);
  } finally { await app.close(); }
});

test('removing the last file from a watched folder removes its title', async () => {
  const f = await fixtures();
  const root = await fs.mkdtemp(path.join(f.dir, 'watch-last-')), media = path.join(root, 'Movies'), profile = path.join(root, 'profile');
  await fs.mkdir(media, { recursive: true });
  await fs.mkdir(profile);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, folders: [media] }));
  await fs.copyFile(f.mkv, path.join(media, 'Only Movie.mkv'));
  const app = await electron.launch(launchOptions(profile));
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole('button', { name: 'Open Only Movie', exact: true })).toBeVisible();
    await fs.rm(path.join(media, 'Only Movie.mkv'));
    await expect(page.getByRole('button', { name: 'Open Only Movie', exact: true })).toHaveCount(0);
  } finally { await app.close(); }
});

test('finished files enter watched folders without Rescan and pending files stay hidden', async () => {
  const f = await fixtures();
  const root = await fs.mkdtemp(path.join(f.dir, 'watch-root-'));
  const media = path.join(root, 'Movies'), pending = path.join(media, '.matro-pending'), profile = path.join(root, 'profile');
  await fs.mkdir(pending, { recursive: true });
  await fs.mkdir(profile);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, folders: [media] }));
  await fs.copyFile(f.mkv, path.join(media, 'Finished While Closed.mkv'));
  const app = await electron.launch(launchOptions(profile));
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole('button', { name: 'Open Finished While Closed', exact: true })).toBeVisible();
    await fs.copyFile(f.mkv, path.join(pending, 'Watched Folder Movie.mkv'));
    await fs.copyFile(f.mkv, path.join(media, 'Other Movie.mkv'));
    await expect(page.getByRole('button', { name: 'Open Other Movie', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open Watched Folder Movie', exact: true })).toHaveCount(0);
    await fs.rename(path.join(pending, 'Watched Folder Movie.mkv'), path.join(media, 'Watched Folder Movie.mkv'));
    await expect(page.getByRole('button', { name: 'Open Watched Folder Movie', exact: true })).toBeVisible();
    await fs.rm(path.join(media, 'Watched Folder Movie.mkv'));
    await expect(page.getByRole('button', { name: 'Open Watched Folder Movie', exact: true })).toHaveCount(0);
  } finally { await app.close(); }
});

test('audio delay is independent of the subtitle delay, reloads the stream and is remembered', async () => {
  const f = await fixtures(), folder = path.join(f.dir, `audio-delay-${Date.now()}`); await fs.mkdir(folder);
  const video = path.join(folder, 'Northbound.S01E04.Echoes.mkv'); await fs.copyFile(f.mkv, video);
  const item = describe(video), profile = path.join(folder, 'profile'); await fs.mkdir(profile);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items: [item], folders: [], queue: [], progress: {}, preferences: { autoplay: false, volume: .3, motion: 'off' } }));
  const app = await electron.launch(launchOptions(profile)), page = await app.firstWindow();
  try {
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    await page.getByRole('button', { name: 'Audio and subtitles', exact: true }).click();
    await page.getByRole('button', { name: /^Timing & style/ }).click();
    const source = await page.locator('video').getAttribute('src');
    for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Audio later by 0.1 seconds', exact: true }).click();
    await expect(page.locator('.audio-delay output')).toHaveText('+0.3 s');
    await expect(page.locator('.delay-controls output')).toHaveText('0.0 s');
    await expect(page.locator('video')).not.toHaveAttribute('src', source);
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    await page.getByRole('button', { name: 'Audio earlier by 0.1 seconds', exact: true }).click();
    await expect(page.locator('.audio-delay output')).toHaveText('+0.2 s');
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await expect(page.locator('.audio-delay output')).toHaveText('0.0 s');
    await page.getByRole('button', { name: 'Audio later by 0.1 seconds', exact: true }).click();
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    const tracks = Object.values((await page.evaluate(() => window.matro.load())).preferences.tracks);
    expect(tracks.map(t => t.audioDelay)).toEqual([.1]);
    expect(tracks.map(t => t.delay ?? 0)).toEqual([0]);
  } finally { await app.close(); }
});

test('default audio language and subtitle mode apply to a title with no remembered choice', async () => {
  const f = await fixtures(), folder = path.join(f.dir, `defaults-${Date.now()}`); await fs.mkdir(folder);
  const video = path.join(folder, 'Northbound.S01E03.The.Long.Thaw.mkv'); await fs.copyFile(f.mkv, video);
  const profile = path.join(folder, 'profile'); await fs.mkdir(profile);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items: [describe(video)], folders: [], queue: [], progress: {}, preferences: { autoplay: false, volume: .3, motion: 'off' } }));
  const launch = launchOptions(profile); let app = await electron.launch(launch), page = await app.firstWindow();
  try {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await dropdown(page.locator('select[aria-label="Preferred audio language"]')).pickValue('pl');
    await page.getByRole('button', { name: 'Always', exact: true }).click();
    await dropdown(page.locator('select[aria-label="Preferred subtitle language"]')).pickValue('en');
    await expect.poll(async () => (await page.evaluate(() => window.matro.load())).preferences.trackDefaults).toEqual({ audio: 'pl', subtitles: 'always', subtitleLanguage: 'en' });
    await app.close(); app = await electron.launch(launch); page = await app.firstWindow();
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    await page.getByRole('button', { name: 'Audio and subtitles', exact: true }).click();
    await expect(page.locator('[data-audio="2"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-subtitle="3"]')).toHaveAttribute('aria-pressed', 'true');
    // Choosing the other dub for this show is remembered and beats the default next time.
    await page.locator('[data-audio="1"]').click();
    await expect(page.locator('[data-audio="1"]')).toHaveAttribute('aria-pressed', 'true');
  } finally { await app.close(); }
});

test('movie browsing combines sorting, watch status and runtime with keyboard focus', async () => {
  const f = await fixtures();
  const profile = await fs.mkdtemp(path.join(f.dir, 'browse-profile-'));
  const items = ['Alpha', 'Bravo', 'Charlie'].map((title, index) => ({
    ...describe(path.join(f.dir, title + '.mkv')), added: index + 1, duration: index === 1 ? 3600 : 1200,
  }));
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items,
    progress: { [items[0].id]: { completed: true, position: 1200, duration: 1200 } },
  }));
  const app = await electron.launch(launchOptions(profile));
  try {
    const page = await app.firstWindow();
    await page.locator('.dock [data-tab="movie"]').click();
    const names = page.locator('.grid .card-name');
    await expect(names).toHaveText(['Alpha', 'Bravo', 'Charlie']);
    const sort = dropdown(page.locator('select[data-browse-option="sort"]'));
    await sort.trigger.focus();
    await page.keyboard.press('ArrowDown'); // opens on Title
    await page.keyboard.press('ArrowDown'); // Date added
    await page.keyboard.press('Enter');
    await expect(sort.trigger).toBeFocused();
    await expect(names).toHaveText(['Charlie', 'Bravo', 'Alpha']);
    const short = page.getByLabel('Under 40 minutes');
    await short.focus();
    await page.keyboard.press('Space');
    await expect(short).toBeChecked();
    await expect(short).toBeFocused();
    await expect(names).toHaveText(['Charlie', 'Alpha']);
    await page.getByRole('button', { name: 'Unwatched', exact: true }).click();
    await expect(names).toHaveText(['Charlie']);
  } finally { await app.close(); }
});

test('the sleep timer stops autoplay and Media Session controls the full timeline', async () => {
  const f = await fixtures(), folder = await fs.mkdtemp(path.join(f.dir, 'sleep-timer-'));
  const files = [1, 2].map(n => path.join(folder, `Northbound.S01E0${n}.mp4`));
  await writeDirectVideo(f.mkv, files[0]);
  await fs.copyFile(files[0], files[1]);
  const items = files.map(file => describe(file)), profile = path.join(folder, 'profile'); await fs.mkdir(profile);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items, folders: [], preferences: { autoplay: true, volume: .3, motion: 'off' } }));
  const app = await electron.launch(launchOptions(profile)), page = await app.firstWindow();
  try {
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.evaluate(() => {
      const session = navigator.mediaSession, set = session.setActionHandler.bind(session);
      window.testMediaActions = {};
      session.setActionHandler = (action, handler) => { set(action, handler); window.testMediaActions[action] = handler; };
    });
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    const video = page.locator('video');
    await expect.poll(() => page.evaluate(() => navigator.mediaSession.metadata?.artist)).toBe('Northbound');
    await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    const dispatch = (action, details = {}) => page.evaluate(({ action, details }) => window.testMediaActions[action](details), { action, details });
    await dispatch('pause');
    await expect(video).toHaveJSProperty('paused', true);
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Playback settings', exact: true }).click();
    await page.getByRole('button', { name: /^Sleep timer/ }).click();
    await page.getByRole('button', { name: 'End of episode', exact: true }).click();
    await expect(page.getByRole('button', { name: 'End of episode', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await dispatch('seekto', { seekTime: 10 });
    await expect(page.locator('#position')).toHaveText('0:10');
    await expect.poll(() => video.evaluate(v => !v.seeking && Math.abs(v.currentTime - 10) < .05)).toBe(true);
    await dispatch('play');
    await expect(page.getByRole('button', { name: 'Off', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(video).toHaveJSProperty('ended', true);
    await expect(page.locator('.player-heading p')).toHaveText('Northbound · S1 E1');
    await dispatch('nexttrack');
    await expect(page.locator('.player-heading p')).toHaveText('Northbound · S1 E2');
    await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    await page.clock.install();
    await page.getByRole('button', { name: 'Playback settings', exact: true }).click();
    await page.getByRole('button', { name: /^Sleep timer/ }).click();
    await page.getByRole('button', { name: '15 minutes', exact: true }).click();
    await page.clock.fastForward(15 * 60_000);
    await expect(page.getByRole('button', { name: 'Off', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(video).toHaveJSProperty('paused', true);
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    // Leaving awaits the progress save before Media Session is cleared.
    await expect.poll(() => page.evaluate(() => [navigator.mediaSession.metadata, window.testMediaActions.nexttrack])).toEqual([null, null]);
  } finally { await app.close(); }
});

test('a season or a whole show is marked watched in one step', async () => {
  const f = await fixtures();
  const names = ['Batchwatch.S01E01.One.mkv', 'Batchwatch.S01E02.Two.mkv', 'Batchwatch.S02E01.Three.mkv'].map(name => path.join(f.dir, name));
  await Promise.all(names.map(file => fs.copyFile(f.mkv, file)));
  const [one, two, three] = names.map(file => describe(file));
  const profile = path.join(f.dir, `batch-profile-${Date.now()}`); await fs.mkdir(profile);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, folders: [], items: [one, two, three], queue: [], progress: {}, preferences: { autoplay: false, volume: .3, motion: 'off' } }));
  const app = await electron.launch(launchOptions(profile)), page = await app.firstWindow();
  const done = async () => Object.entries((await page.evaluate(() => window.matro.load())).progress).filter(([, p]) => p.completed).map(([id]) => id).sort();
  try {
    await page.getByRole('button', { name: 'Open Batchwatch', exact: true }).press('Enter');
    // "Mark earlier watched" is gone from the rows; the show and season buttons remain.
    await expect(page.locator('[data-mark-before]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Mark show watched' }).click();
    await expect.poll(done).toEqual([one.id, two.id, three.id].sort());
    await page.getByRole('button', { name: 'Mark show unwatched' }).click();
    await expect.poll(done).toEqual([]);
    await page.getByRole('tab', { name: /Season 1/ }).click();
    await page.locator('[data-season-panel="1"] [data-mark-season="1"]').click();
    await expect.poll(done).toEqual([one.id, two.id].sort());
  } finally { await app.close(); }
});

test('watch history lists what was played with dates and opens the title', async () => {
  const f = await fixtures();
  const names = ['Historian.S01E01.One.mkv', 'Historian.S01E02.Two.mkv', 'Historian.S01E03.Three.mkv'].map(name => path.join(f.dir, name));
  await Promise.all(names.map(file => fs.copyFile(f.mkv, file)));
  const [one, two, three] = names.map(file => describe(file)), now = Date.now();
  const profile = path.join(f.dir, `history-profile-${Date.now()}`); await fs.mkdir(profile);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, folders: [], items: [one, two, three], queue: [], preferences: { autoplay: false, volume: .3, motion: 'off' },
    progress: { [one.id]: { position: 5, duration: 12, completed: false, updated: now }, [two.id]: { position: 11.9, duration: 12, completed: true, updated: now - 20 * 864e5 }, [three.id]: { position: 0, duration: 12, completed: true, updated: now } } }));
  const app = await electron.launch(launchOptions(profile)), page = await app.firstWindow();
  try {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('button', { name: /^Watch history/ }).click();
    // A page, not a dialog box: the title, how many were played, a period, then each day with its rows.
    const dialog = page.getByRole('dialog', { name: 'Watch history' });
    await expect(dialog.getByRole('heading', { name: 'Watch history', level: 1 })).toBeFocused();
    await expect(dialog.getByRole('heading', { name: 'Today', level: 2 })).toBeVisible();
    await expect(dialog.locator('[data-history-item]')).toHaveCount(1);
    await expect(dialog.getByText('1 item played', { exact: true })).toBeVisible();
    const first = dialog.locator(`[data-history-item="${one.id}"]`);
    await expect(first.locator('.hist-kicker')).toHaveText('Historian · S1 E1');
    await expect(first.locator('.hist-title')).toHaveText('One');
    await expect(first.locator('.hist-state')).toContainText('Stopped at 0:05 of 0:12');
    await expect(first).toHaveAccessibleName(/^Open Historian, S1 E1, One\. .+\. Stopped at 0:05 of 0:12$/);
    await expect(first.locator('.hist-art')).toBeVisible();
    await dialog.getByRole('button', { name: 'Last 30 days' }).click();
    await expect(dialog.getByRole('button', { name: 'Last 30 days' })).toBeFocused();
    await expect(dialog.getByRole('button', { name: 'Last 30 days' })).toHaveAttribute('aria-pressed', 'true');
    await expect(dialog.locator('[data-history-item]')).toHaveCount(2);
    await expect(dialog.getByRole('heading', { level: 2 })).toHaveCount(2);
    await expect(dialog.getByText('2 items played', { exact: true })).toBeVisible();
    await expect(dialog).toContainText('Finished');
    // A title that was only marked watched has no played position, so it is not history.
    await expect(dialog.locator(`[data-history-item="${three.id}"]`)).toHaveCount(0);
    // Back to the shortest period.
    await dialog.getByRole('button', { name: 'Last 7 days' }).click();
    await expect(dialog.locator('[data-history-item]')).toHaveCount(1);
    // Esc steps back out of the history page only; Settings underneath stays. Browser Back and Forward do the same.
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(settings).toBeVisible();
    await page.goForward();
    await expect(dialog).toBeVisible();
    await page.goBack();
    await expect(dialog).toBeHidden();
    await expect(settings).toBeVisible();
    await settings.getByRole('button', { name: /^Watch history/ }).click();
    await page.locator(`[data-history-item="${one.id}"]`).click();
    await expect(page.locator('#detail-overlay')).toBeVisible();
    await expect(dialog).toBeHidden();
    await expect(settings).toBeHidden();
    // Back from the title returns to the history it was opened from.
    await page.goBack();
    await expect(dialog).toBeVisible();
    await expect(page.locator('#detail-overlay')).toHaveCount(0);
    await expect(dialog.getByRole('heading', { name: 'Watch history', level: 1 })).toBeFocused();
    // A second Esc in the same breath, before the browser's Back step lands, must not pop Settings as well.
    await page.evaluate(() => { for (let i = 0; i < 2; i++) document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    await expect(dialog).toBeHidden();
    await expect(settings).toBeVisible();
  } finally { await app.close(); }
});

test('watch history says so when it is empty and keeps stills and lengths out of spoiler-safe rows', async () => {
  const f = await fixtures(), folder = await fs.mkdtemp(path.join(f.dir, 'history-quiet-')), file = path.join(folder, 'Quiet.S01E01.Pilot.mkv');
  await fs.copyFile(f.mkv, file);
  // Local artwork next to the show gives it a backdrop for the history row to use.
  const backdrop = path.join(folder, 'fanart.jpg');
  await run(ffmpeg, ['-y', '-i', f.mkv, '-frames:v', '1', backdrop]);
  await fs.copyFile(backdrop, path.join(folder, 'poster.jpg'));
  const episode = describe(file), played = { [episode.id]: { position: 5, duration: 12, completed: false, updated: Date.now() } };
  for (const [name, progress, preferences] of [['empty', {}, {}], ['art', played, {}], ['spoiler-safe', played, { spoilerSafe: true }]]) {
    const profile = await fs.mkdtemp(path.join(f.dir, 'history-states-'));
    await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, folders: [folder], items: [episode], queue: [], progress, preferences: { autoplay: false, volume: .3, motion: 'off', ...preferences } }));
    const launch = launchOptions(profile); launch.env.MATRO_METADATA = '';
    const app = await electron.launch(launch), page = await app.firstWindow();
    try {
      // History builds its rows on open. Wait for the local art scan to reach the renderer first.
      await expect(page.locator('#reel .reel-poster img')).toHaveCount(1);
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: /^Watch history/ }).click();
      const dialog = page.getByRole('dialog', { name: 'Watch history' });
      if (name === 'empty') {
        await expect(dialog.getByText('Nothing played in this period.', { exact: true })).toBeVisible();
        await expect(dialog.locator('[data-history-item]')).toHaveCount(0);
        await dialog.getByRole('button', { name: 'All time' }).click();
        await expect(dialog.getByText('Your watch history is empty.', { exact: true })).toBeVisible();
      } else {
        await expect(dialog.locator('[data-history-item]')).toHaveCount(1);
        // The same episode: its backdrop and length show, until spoiler-safe hides both.
        await expect(dialog.locator('.hist-art img')).toHaveCount(name === 'art' ? 1 : 0);
        await expect(dialog.locator('.hist-state')).toHaveText(name === 'art' ? /Stopped at 0:05 of 0:12$/ : /Stopped at 0:05$/);
      }
    } finally { await app.close(); }
  }
});

test('local settings page opens from the gear, has no account or host sections, and closes with back and Escape', async () => {
  const f = await fixtures();
  const profile = await fs.mkdtemp(path.join(f.dir, 'settings-profile-'));
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items: [], folders: [], queue: [], progress: {}, preferences: { autoplay: false, volume: .3, motion: 'off' } }));
  const app = await electron.launch(launchOptions(profile)), page = await app.firstWindow();
  try {
    const gear = page.getByRole('button', { name: 'Settings', exact: true });
    await expect(page.getByRole('button', { name: 'About Matro and this library' })).toHaveCount(0);
    await gear.click();
    await expect(gear).toHaveClass(/turned/);
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    await expect(dialog.getByRole('navigation').getByRole('button')).toHaveText(['Playback', 'Appearance', 'Library', 'About']);
    await expect(dialog.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: /^Download to the server/ })).toHaveCount(0);
    await expect(dialog).toContainText('Local files and SSH media. No account, no uploads.');
    await dialog.getByRole('button', { name: /^Folders/ }).click();
    await expect(dialog.getByRole('heading', { name: 'Folders' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Close settings' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(gear).not.toHaveClass(/turned/);
    await gear.click();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  } finally { await app.close(); }
});

test('player keeps the speed over a reload and stops at the ends of a show', async () => {
  const f = await fixtures(), folder = path.join(f.dir, `player-parity-${Date.now()}`), profile = path.join(folder, 'profile'); await fs.mkdir(profile, { recursive: true });
  const chapters = path.join(folder, 'chapters.txt');
  await fs.writeFile(chapters, ';FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=6000\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=6000\nEND=12000\ntitle=The thaw\n');
  const first = path.join(folder, 'Northbound.S01E01.mkv'), second = path.join(folder, 'Northbound.S01E02.mkv');
  await run(ffmpeg, ['-y', '-v', 'error', '-i', f.mkv, '-i', chapters, '-map', '0', '-map_chapters', '1', '-c', 'copy', first]);
  await fs.copyFile(first, second);
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items: [describe(first), describe(second)], folders: [], queue: [], progress: {}, preferences: { autoplay: false, volume: .3, motion: 'off' } }));
  const app = await electron.launch(launchOptions(profile)), page = await app.firstWindow();
  try {
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    const video = page.locator('video');
    await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(.2);
    await expect(page.getByRole('button', { name: 'Previous episode' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Next episode' })).toBeEnabled();
    // Speed and chapters live in the settings menu; each choice is a full-width row.
    await page.getByRole('button', { name: 'Playback settings', exact: true }).click();
    await page.getByRole('button', { name: /^Speed Normal/ }).press('Enter');
    await page.getByRole('button', { name: '1.25×', exact: true }).press('Enter');
    await expect.poll(() => video.evaluate(v => v.playbackRate)).toBe(1.25);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^Chapters/ }).click();
    const chapter = page.locator('.chapter-button');
    await expect(chapter).toHaveCount(2);
    await expect(chapter.nth(1)).toHaveText('The thaw0:06');
    await chapter.nth(1).press('Enter');
    await expect(chapter.nth(1)).toHaveAttribute('aria-pressed', 'true');
    expect(await narrowRows(page)).toEqual([]);
    await page.getByRole('button', { name: 'Close playback settings' }).click();

    await page.getByRole('button', { name: 'Audio and subtitles', exact: true }).click();
    await expect(page.locator('.track-option[data-audio]').first()).toContainText('Mono');
    await expect(page.locator('.sub-sample, [data-action="size-reset"], [data-action="delay-reset"]')).toHaveCount(0);

    // A new audio track loads a new stream into the same element.
    const source = await video.getAttribute('src');
    await page.locator('.track-option[data-audio]').nth(1).click();
    await expect(video).not.toHaveAttribute('src', source);
    await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(.1);
    expect(await video.evaluate(v => v.playbackRate)).toBe(1.25);

    await page.getByRole('button', { name: 'Close audio and subtitles' }).click();
    await page.getByRole('button', { name: 'Mark watched', exact: true }).click();
    await page.getByRole('button', { name: 'Next episode' }).click();
    await expect(page.getByRole('button', { name: 'Next episode' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Previous episode' })).toBeEnabled();
  } finally { await app.close(); }
});

test('a file that cannot open offers details, Try again and Back, and a slow one can be cancelled', async () => {
  const f = await fixtures(), folder = path.join(f.dir, `player-status-${Date.now()}`), profile = path.join(folder, 'profile'); await fs.mkdir(profile, { recursive: true });
  const broken = path.join(folder, 'Broken.mkv'); await fs.writeFile(broken, 'not a video');
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items: [describe(broken)], folders: [], queue: [], progress: {}, preferences: { autoplay: false, volume: .3, motion: 'off' } }));
  const app = await electron.launch(launchOptions(profile)), page = await app.firstWindow();
  try {
    const open = async () => {
      await page.getByRole('button', { name: 'Open Broken', exact: true }).click();
      await page.getByRole('button', { name: 'Play now', exact: true }).click();
    };
    await open();
    const card = page.getByRole('alert');
    await expect(card.getByRole('heading', { name: 'Couldn’t play this file.' })).toBeVisible();
    await expect(card).not.toContainText('Error invoking remote method');
    const details = card.getByRole('button', { name: 'Show details' });
    if (await details.count()) {
      await details.press('Enter');
      await expect(card.getByRole('button', { name: 'Hide details' })).toHaveAttribute('aria-expanded', 'true');
      await expect(card.locator('.stage-details')).toBeVisible();
    }
    await card.getByRole('button', { name: 'Try again' }).press('Enter');
    await expect(card.getByRole('button', { name: 'Try again' })).toBeVisible();
    await card.getByRole('button', { name: 'Back', exact: true }).press('Enter');
    await page.waitForTimeout(450); // a Back right after leaving the player is ignored
    await page.getByRole('button', { name: 'Close details' }).click();
    await expect(page.locator('.player-layout')).toHaveCount(0);

    await app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('media:inspect'); ipcMain.handle('media:inspect', () => new Promise(() => {})); });
    await page.reload();
    await open();
    await expect(page.getByRole('status').filter({ hasText: 'Preparing playback' })).toBeVisible();
    await expect(page.locator('.stage-clock')).toHaveText('· 0:02');
    await page.getByRole('button', { name: 'Cancel and go back' }).press('Enter');
    await expect(page.locator('.player-layout')).toHaveCount(0);
  } finally { await app.close(); }
});

test('desktop mouse back and forward step through title details and tabs', async ({}, testInfo) => {
  const profile = testInfo.outputPath('profile'), file = path.join(profile, 'Northbound.mkv');
  await fs.mkdir(profile, { recursive: true });
  await fs.writeFile(file, '');
  await fs.writeFile(path.join(profile, 'library.json'), JSON.stringify({ libraryVersion: 2, items: [describe(file)], folders: [], progress: {}, preferences: { motion: 'off' } }));
  const app = await electron.launch(launchOptions(profile));
  try {
    const page = await app.firstWindow();
    const command = name => app.evaluate(({ BrowserWindow }, cmd) => BrowserWindow.getAllWindows()[0].emit('app-command', {}, cmd), name);
    await expect(page.getByRole('button', { name: 'Open Northbound', exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await expect(page.locator('#detail-overlay')).toBeVisible();
    await command('browser-backward');
    await expect(page.locator('#detail-overlay')).toHaveCount(0);
    await command('browser-forward');
    await expect(page.locator('#detail-overlay')).toBeVisible();
    await command('browser-backward');
    await expect(page.locator('#detail-overlay')).toHaveCount(0);

    await page.locator('.dock-item[data-tab="movie"]').click();
    await expect(page.locator('.dock-item[data-tab="movie"]')).toHaveAttribute('aria-current', 'page');
    await page.locator('.dock-item[data-tab="search"]').click();
    await expect(page.locator('.dock-item[data-tab="search"]')).toHaveAttribute('aria-current', 'page');
    await command('browser-backward');
    await expect(page.locator('.dock-item[data-tab="movie"]')).toHaveAttribute('aria-current', 'page');
    await command('browser-forward');
    await expect(page.locator('.dock-item[data-tab="search"]')).toHaveAttribute('aria-current', 'page');
  } finally { await app.close(); }
});

test('settings search filters rows, says when nothing matches and works from the keyboard', async ({}, testInfo) => {
  const profile = testInfo.outputPath('profile'); await fs.mkdir(profile, { recursive: true });
  const app = await electron.launch(launchOptions(profile));
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' }), search = settings.getByRole('searchbox', { name: 'Search settings' });
    const sections = settings.locator('.set-section:visible'), tabs = settings.locator('.set-tab:visible');
    await expect(sections).toHaveCount(4);
    // "/" focuses the search; matching ignores case and accents and marks the matched letters.
    const column = () => settings.locator('.set-page').evaluate(node => Math.round(node.getBoundingClientRect().width));
    const normal = await column();
    await page.keyboard.press('/');
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('');
    await page.keyboard.type('THÈME');
    await expect(sections).toHaveCount(1);
    await expect(tabs).toHaveText(['Appearance']);
    await expect(settings.locator('mark')).toHaveText(['Theme']);
    await expect(settings.getByText('Poster motion')).toBeHidden();
    // Enter lands on the first match's control.
    await page.keyboard.press('Enter');
    await expect(settings.getByRole('button', { name: 'System', exact: true })).toBeFocused();
    // A section name keeps the whole section.
    await search.fill('playback');
    await expect(settings.getByText('Poster motion')).toBeVisible();
    await expect(settings.getByText('Hide episode spoilers')).toBeVisible();
    // Nothing found says so and hides every section.
    await search.fill('zzqx');
    await expect(settings.getByRole('status').filter({ hasText: 'No settings match "zzqx"' })).toBeVisible();
    await expect(sections).toHaveCount(0);
    // The page column and the title keep their width whatever the results are, and the title never breaks mid-word.
    expect(await column()).toBe(normal);
    expect(await settings.locator('.set-page .page-title').evaluate(node => node.getClientRects().length && Math.round(node.getBoundingClientRect().height))).toBeLessThan(80);
    // What lives inside a sub-panel surfaces as the row that opens it.
    await search.fill('add folder');
    const folders = settings.getByRole('button', { name: /^Folders/ });
    await expect(folders).toContainText('Add folder');
    await page.keyboard.press('Enter');
    await expect(folders).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(settings.getByRole('heading', { name: 'Folders', level: 1 })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(folders).toBeFocused();
    // Ctrl+F comes back to the search; Esc clears it first, then closes settings.
    await page.keyboard.press('Control+f');
    await expect(search).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(search).toHaveValue('');
    await expect(sections).toHaveCount(4);
    await expect(settings).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
  } finally { await app.close(); }
});
