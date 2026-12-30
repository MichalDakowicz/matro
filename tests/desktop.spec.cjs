const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { fixtures, narrowRows } = require('./fixtures.cjs');
const { dropdown } = require('./dropdown.cjs');
const { describe, ffmpeg, run } = require('../packages/core/desktop/media.cjs');

function launchOptions(profile) {
  const env = { ...process.env, MATRO_USER_DATA: profile, MATRO_METADATA: 'off' }; delete env.ELECTRON_RUN_AS_NODE;
  return process.env.MATRO_EXECUTABLE ? { executablePath: process.env.MATRO_EXECUTABLE, args: [`--user-data-dir=${profile}`, '--mute-audio'], env } : { args: [path.resolve(__dirname, '..')], env };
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

test('existing automatic skip markers are corrected when the desktop library opens', async ({}, testInfo) => {
  const f = await fixtures(), profile = testInfo.outputPath('legacy-markers');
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

test('existing folder library migrates to two shows and one movie without losing progress', async ({}, testInfo) => {
  const root = testInfo.outputPath('grouping');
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

test('desktop library, MKV playback, tracks, seeking, Up next and persistence', async ({}, testInfo) => {
  const f = await fixtures();
  const profile = testInfo.outputPath('profile'); await fs.mkdir(profile, { recursive: true });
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

test('show tracking, early progress, completion, season groups, skip markers and track choices persist', async ({}, testInfo) => {
  const f = await fixtures();
  const { run, ffmpeg } = require('../packages/core/desktop/media.cjs');
  const root = testInfo.outputPath('tracking'); await fs.mkdir(root, { recursive: true });
  const second = path.join(root, 'Northbound.S01E04.Second.mkv');
  const third = path.join(root, 'Northbound.S02E01.Third.mkv');
  await run(ffmpeg, ['-y', '-v', 'error', '-i', f.mkv, '-map', '0:v', '-map', '0:s', '-map', '0:a:0', '-map', '0:a:1', '-c', 'copy', second]);
  await fs.copyFile(second, third);
  const profile = path.join(root, 'profile'); await fs.mkdir(profile, { recursive: true });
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

test('show Up next lists remaining episodes by season, autoplays next episode, and stays hidden for movies', async ({}, testInfo) => {
  const f = await fixtures();
  const root = testInfo.outputPath('up-next'); await fs.mkdir(root, { recursive: true });
  const second = path.join(root, 'Northbound.S01E04.Queue.mkv'), last = path.join(root, 'Northbound.S02E01.Queue.mkv');
  const other = path.join(root, 'Elsewhere.S01E01.Queue.mkv'), movie = path.join(root, 'QueueMovie.mkv'), arriving = path.join(root, 'Northbound.S01E05.Arrival.mkv');
  for (const file of [second, last, other, movie, arriving]) await fs.copyFile(f.mkv, file);
  const items = [f.mkv, second, last, other, movie].map(file => describe(file));
  const profile = path.join(root, 'profile'); await fs.mkdir(profile, { recursive: true });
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

test('show continuation crosses seasons, finds a skipped episode and preserves dismissal', async ({}, testInfo) => {
  const f = await fixtures();
  const root = testInfo.outputPath('continuation'); await fs.mkdir(root, { recursive: true });
  const last = path.join(root, 'Northbound.S01E04.Continuation.mkv'), next = path.join(root, 'Northbound.S02E01.Continuation.mkv');
  await Promise.all([fs.copyFile(f.mkv, last), fs.copyFile(f.mkv, next)]);
  const [skipped, seasonEnd, seasonStart] = [f.mkv, last, next].map(file => describe(file));
  const profile = path.join(root, 'profile'); await fs.mkdir(profile);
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

test('subtitles stay right after seeks and 5-second skips, paused or playing', async ({}, testInfo) => {
  const f = await fixtures(), items = [describe(f.mkv)], profile = testInfo.outputPath('subtitle-seek'); await fs.mkdir(profile, { recursive: true });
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

test('position is saved when leaving right after a seek and when the window is closed', async ({}, testInfo) => {
  const f = await fixtures(), item = describe(f.mkv), profile = testInfo.outputPath('exit-profile'); await fs.mkdir(profile, { recursive: true });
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

test('a season or a whole show is marked watched in one step', async ({}, testInfo) => {
  const f = await fixtures();
  const root = testInfo.outputPath('batchwatch'); await fs.mkdir(root, { recursive: true });
  const names = ['Batchwatch.S01E01.One.mkv', 'Batchwatch.S01E02.Two.mkv', 'Batchwatch.S02E01.Three.mkv'].map(name => path.join(root, name));
  await Promise.all(names.map(file => fs.copyFile(f.mkv, file)));
  const [one, two, three] = names.map(file => describe(file));
  const profile = path.join(root, 'profile'); await fs.mkdir(profile);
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

test('watch history lists what was played with dates and opens the title', async ({}, testInfo) => {
  const f = await fixtures();
  const root = testInfo.outputPath('history'); await fs.mkdir(root, { recursive: true });
  const names = ['Historian.S01E01.One.mkv', 'Historian.S01E02.Two.mkv', 'Historian.S01E03.Three.mkv'].map(name => path.join(root, name));
  await Promise.all(names.map(file => fs.copyFile(f.mkv, file)));
  const [one, two, three] = names.map(file => describe(file)), now = Date.now();
  const profile = path.join(root, 'profile'); await fs.mkdir(profile);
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

test('a file that cannot open offers details, Try again and Back, and a slow one can be cancelled', async ({}, testInfo) => {
  const folder = testInfo.outputPath('player-status'), profile = path.join(folder, 'profile'); await fs.mkdir(profile, { recursive: true });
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
