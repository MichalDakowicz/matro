const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../packages/core/server');
const { ffmpeg, run } = require('../packages/core/desktop/media.cjs');

async function makeLongMp4(file, seconds = 1200) {
  await run(ffmpeg, [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=black:size=160x90:rate=1',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'stillimage', '-g', '1',
    '-c:a', 'aac', '-b:a', '16k',
    '-movflags', '+faststart',
    '-t', String(seconds),
    file,
  ]);
}

async function seekTo(page, seconds) {
  await page.locator('#seek').evaluate((input, value) => {
    input.value = String(value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, seconds);
}

async function waitForPlayback(page) {
  const video = page.locator('video');
  await expect.poll(() => video.evaluate(v => v.videoWidth)).toBeGreaterThan(0);
  await expect.poll(() => video.evaluate(v => v.duration)).toBeGreaterThan(1180);
  await expect.poll(() => video.evaluate(v => v.played.length > 0 && v.played.end(0) - v.played.start(0))).toBeGreaterThan(0.05);
  return video;
}

function desktopLaunchOptions(profile) {
  const env = { ...process.env, MATRO_USER_DATA: profile, MATRO_METADATA: 'off' };
  delete env.ELECTRON_RUN_AS_NODE;
  return process.env.MATRO_EXECUTABLE
    ? { executablePath: process.env.MATRO_EXECUTABLE, args: [`--user-data-dir=${profile}`, '--mute-audio'], env }
    : { args: [path.resolve(__dirname, '..')], env };
}

test('count as watched near the end marks movies and episodes on leave/beforeunload/ended, skips visibilitychange and unplayed resumes, and respects Off', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-near-end-'));
  const media = path.join(root, 'media');
  await fs.mkdir(media);
  const movieA = path.join(media, 'Harbor.Lights.mp4');
  const movieB = path.join(media, 'Night.Ferry.mp4');
  const movieC = path.join(media, 'Before.Unload.mp4');
  const movieD = path.join(media, 'Natural.End.mp4');
  const movieE = path.join(media, 'Saved.Unplayed.mp4');
  const ep1 = path.join(media, 'Northbound.S01E01.mp4');
  const ep2 = path.join(media, 'Northbound.S01E02.mp4');
  await makeLongMp4(movieA, 1200);
  for (const target of [movieB, movieC, movieD, movieE, ep1, ep2]) await fs.copyFile(movieA, target);

  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    const userId = await app.createUser('head', 'near-end-password', 'admin');
    await library.addFolder(media);
    const items = db.prepare('SELECT id, path FROM items').all();
    const idOf = name => items.find(item => path.basename(item.path) === name).id;
    const movieAId = idOf('Harbor.Lights.mp4');
    const movieBId = idOf('Night.Ferry.mp4');
    const movieCId = idOf('Before.Unload.mp4');
    const movieDId = idOf('Natural.End.mp4');
    const movieEId = idOf('Saved.Unplayed.mp4');
    const ep1Id = idOf('Northbound.S01E01.mp4');
    const readState = () => JSON.parse(db.prepare('SELECT data FROM user_state WHERE user_id = ?').get(userId)?.data || '{}');

    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: base };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();

    await page.getByLabel('Username', { exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('near-end-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Profile: head' })).toBeVisible();

    // Verify settings row, default value (Last 5 min), search, and narrow-width chip reachability.
    await page.getByRole('button', { name: 'Profile: head' }).click();
    const settings = page.getByRole('dialog', { name: 'Profile and settings' });
    const search = settings.getByRole('searchbox', { name: 'Search settings' });
    await search.fill('near the end');
    await expect(settings.getByText('Count as watched near the end')).toBeVisible();
    await expect(settings.getByText('Stopping in the last few minutes marks it watched.')).toBeVisible();
    const group = settings.getByRole('group', { name: 'Count as watched near the end' });
    await expect(group.getByRole('button', { name: 'Last 5 min', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(group.getByRole('button', { name: 'Off', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await search.fill('10 min');
    await expect(settings.getByText('Count as watched near the end')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(group.getByRole('button', { name: 'Off', exact: true })).toBeFocused();
    await page.setViewportSize({ width: 375, height: 800 });
    await page.evaluate(() => window.matroTheme.set('light'));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const lastChipBox = await group.getByRole('button', { name: 'Last 10 min', exact: true }).boundingBox();
    expect(lastChipBox).not.toBeNull();
    expect(lastChipBox.x).toBeGreaterThanOrEqual(0);
    expect(lastChipBox.x + lastChipBox.width).toBeLessThanOrEqual(375);
    await page.evaluate(() => window.matroTheme.set('dark'));
    await page.setViewportSize({ width: 1280, height: 800 });
    await settings.getByRole('button', { name: 'Close settings' }).click();

    // 1. Movie with default 5 min: seek to duration - 3 min (1020 s).
    // visibilitychange hidden must NOT mark watched; Back to library MUST mark watched (manual: false).
    await page.getByRole('button', { name: 'Open Harbor Lights', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await waitForPlayback(page);
    await seekTo(page, 1020);
    await expect.poll(() => readState().progress?.[movieAId]?.position || 0).toBeGreaterThanOrEqual(1019);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.visibilityState;
    });
    await page.waitForTimeout(300);
    expect(readState().progress?.[movieAId]?.completed).toBe(false);
    await page.mouse.move(200, 200);
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await page.waitForTimeout(450); // a Back right after leaving the player is ignored
    await page.getByRole('button', { name: 'Close details' }).click();
    await expect.poll(() => readState().progress?.[movieAId]?.completed).toBe(true);
    expect(readState().progress[movieAId].manual).toBe(false);

    // 2. Show episode with default 5 min: play, seek to duration - 3 min, go to Next episode -> ep1 watched.
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await waitForPlayback(page);
    await seekTo(page, 1020);
    await expect.poll(() => readState().progress?.[ep1Id]?.position || 0).toBeGreaterThanOrEqual(1019);
    await page.mouse.move(200, 200);
    await page.getByRole('button', { name: 'Next episode', exact: true }).click();
    await expect.poll(() => readState().progress?.[ep1Id]?.completed).toBe(true);
    expect(readState().progress[ep1Id].manual).toBe(false);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(450); // a Back right after leaving the player is ignored
    await page.getByRole('button', { name: 'Close details' }).click();
    await expect(page.getByRole('button', { name: 'Profile: head' })).toBeVisible();

    // 3. beforeunload while playing near the end marks watched.
    await page.getByRole('button', { name: 'Open Before Unload', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await waitForPlayback(page);
    await seekTo(page, 1020);
    await expect.poll(() => readState().progress?.[movieCId]?.position || 0).toBeGreaterThanOrEqual(1019);
    expect(readState().progress?.[movieCId]?.completed).toBe(false);
    await page.reload();
    await page.getByRole('button', { name: 'Close details' }).click();
    await expect(page.getByRole('button', { name: 'Profile: head' })).toBeVisible();
    await expect.poll(() => readState().progress?.[movieCId]?.completed).toBe(true);
    expect(readState().progress[movieCId].manual).toBe(false);

    // 4. Natural playback ended marks watched.
    await page.getByRole('button', { name: 'Open Natural End', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    const videoD = await waitForPlayback(page);
    await videoD.evaluate(v => { v.currentTime = v.duration - 0.3; });
    await expect.poll(() => readState().progress?.[movieDId]?.completed).toBe(true);
    expect(readState().progress[movieDId].manual).toBe(false);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(450); // a Back right after leaving the player is ignored
    await page.getByRole('button', { name: 'Close details' }).click();
    await expect(page.getByRole('button', { name: 'Profile: head' })).toBeVisible();

    // 5. Film already saved near the end, opened and left without playing, must NOT mark watched.
    await page.evaluate(async id => {
      await fetch('/api/state', { method: 'PUT', headers: { 'x-matro': '1', 'content-type': 'application/json' },
        body: JSON.stringify({ progress: { [id]: { position: 1020, duration: 1200, completed: false, updated: Date.now() } } }) });
    }, movieEId);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Profile: head' })).toBeVisible();
    await page.route(`**/api/items/${movieEId}/direct*`, route => route.abort());
    await page.getByRole('button', { name: 'Open Saved Unplayed', exact: true }).click();
    await page.locator('.detail-actions').getByRole('button', { name: /^Resume / }).click();
    await expect(page.locator('#video')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(450); // a Back right after leaving the player is ignored
    await page.getByRole('button', { name: 'Close details' }).click();
    await expect(page.getByRole('button', { name: 'Profile: head' })).toBeVisible();
    await page.unroute(`**/api/items/${movieEId}/direct*`);
    await page.waitForTimeout(300);
    expect(readState().progress?.[movieEId]?.completed).toBe(false);

    // 6. Set "Count as watched near the end" to Off and verify it persists across reload.
    await page.getByRole('button', { name: 'Profile: head' }).click();
    await group.getByRole('button', { name: 'Off', exact: true }).click();
    await expect(group.getByRole('button', { name: 'Off', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => readState().preferences?.nearEndMinutes).toBe(0);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Profile: head' })).toBeVisible();
    await page.getByRole('button', { name: 'Profile: head' }).click();
    await expect(group.getByRole('button', { name: 'Off', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await settings.getByRole('button', { name: 'Close settings' }).click();

    // 7. Movie with Off: seek to duration - 3 min (1020 s) and go back -> NOT watched (re-checked after settle delay).
    await page.getByRole('button', { name: 'Open Night Ferry', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await waitForPlayback(page);
    await seekTo(page, 1020);
    await expect.poll(() => readState().progress?.[movieBId]?.position || 0).toBeGreaterThanOrEqual(1019);
    await page.mouse.move(200, 200);
    await page.getByRole('button', { name: 'Back (Esc)' }).click();
    await expect(page.locator('.cw', { hasText: 'Night Ferry' })).toBeVisible();
    await page.waitForTimeout(400);
    expect(readState().progress?.[movieBId]?.completed).toBe(false);
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('desktop local mode persists nearEndMinutes in library.json across launches', async ({}, testInfo) => {
  const profile = testInfo.outputPath('desktop-near-end-profile');
  await fs.mkdir(profile, { recursive: true });
  const launch = desktopLaunchOptions(profile);
  const readLibrary = async () => JSON.parse(await fs.readFile(path.join(profile, 'library.json'), 'utf8'));

  let app = await electron.launch(launch);
  try {
    let page = await app.firstWindow();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    let settings = page.getByRole('dialog', { name: 'Settings' });
    let group = settings.getByRole('group', { name: 'Count as watched near the end' });
    await expect(group.getByRole('button', { name: 'Last 5 min', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await group.getByRole('button', { name: 'Last 10 min', exact: true }).click();
    await expect.poll(async () => (await readLibrary()).preferences?.nearEndMinutes).toBe(10);
    await group.getByRole('button', { name: 'Off', exact: true }).click();
    await expect.poll(async () => (await readLibrary()).preferences?.nearEndMinutes).toBe(0);
    await app.close();

    app = await electron.launch(launch);
    page = await app.firstWindow();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    settings = page.getByRole('dialog', { name: 'Settings' });
    group = settings.getByRole('group', { name: 'Count as watched near the end' });
    await expect(group.getByRole('button', { name: 'Off', exact: true })).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await app.close().catch(() => {});
  }
});
