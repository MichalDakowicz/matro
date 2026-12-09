const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../packages/core/server');
const { ffmpeg, run } = require('../packages/core/desktop/media.cjs');

async function makeLongMp4(file, seconds = 720) {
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

test('count as watched near the end marks movies and episodes on leave, and respects Off', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-near-end-'));
  const media = path.join(root, 'media');
  await fs.mkdir(media);
  const movieA = path.join(media, 'Harbor.Lights.mp4');
  const movieB = path.join(media, 'Night.Ferry.mp4');
  const ep1 = path.join(media, 'Northbound.S01E01.mp4');
  const ep2 = path.join(media, 'Northbound.S01E02.mp4');
  await makeLongMp4(movieA, 720);
  await fs.copyFile(movieA, movieB);
  await fs.copyFile(movieA, ep1);
  await fs.copyFile(movieA, ep2);

  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    const userId = await app.createUser('head', 'near-end-password', 'admin');
    await library.addFolder(media);
    const items = db.prepare('SELECT id, path FROM items').all();
    const idOf = name => items.find(item => path.basename(item.path) === name).id;
    const movieAId = idOf('Harbor.Lights.mp4');
    const movieBId = idOf('Night.Ferry.mp4');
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

    // Verify settings row, default value (Last 5 min), and settings search across themes and narrow width.
    await page.getByRole('button', { name: 'Profile: head' }).click();
    const settings = page.getByRole('dialog', { name: 'Profile and settings' });
    const search = settings.getByRole('searchbox', { name: 'Search settings' });
    await search.fill('near the end');
    await expect(settings.getByText('Count as watched near the end')).toBeVisible();
    await expect(settings.getByText('Stopping in the last few minutes marks it watched.')).toBeVisible();
    const group = settings.getByRole('group', { name: 'Count as watched near the end' });
    await expect(group.getByRole('button', { name: 'Last 5 min', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(group.getByRole('button', { name: 'Off', exact: true })).toHaveAttribute('aria-pressed', 'false');
    // Also searchable by option label, and keyboard Enter focuses the segmented control.
    await search.fill('10 min');
    await expect(settings.getByText('Count as watched near the end')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(group.getByRole('button', { name: 'Off', exact: true })).toBeFocused();
    // Narrow viewport and light theme keep the segmented control inside the page without horizontal overflow.
    await page.setViewportSize({ width: 375, height: 800 });
    await page.evaluate(() => window.matroTheme.set('light'));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.evaluate(() => window.matroTheme.set('dark'));
    await page.setViewportSize({ width: 1280, height: 800 });
    await settings.getByRole('button', { name: 'Close settings' }).click();

    // 1. Movie with default 5 min: seek to duration - 3 min (540 s) and go back -> watched (manual: false).
    await page.getByRole('button', { name: 'Open Harbor Lights', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    const video = page.locator('video');
    await expect.poll(() => video.evaluate(v => v.videoWidth)).toBeGreaterThan(0);
    await expect.poll(() => video.evaluate(v => v.duration)).toBeGreaterThan(700);
    await seekTo(page, 540);
    await expect.poll(() => readState().progress?.[movieAId]?.position || 0).toBeGreaterThanOrEqual(539);
    expect(readState().progress?.[movieAId]?.completed).toBe(false);
    await page.mouse.move(200, 200);
    await page.getByRole('button', { name: 'Back to library (Esc)' }).click();
    await expect.poll(() => readState().progress?.[movieAId]?.completed).toBe(true);
    expect(readState().progress[movieAId].manual).toBe(false);

    // 2. Show episode with default 5 min: play, seek to duration - 3 min, go to Next episode -> ep1 watched.
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await expect.poll(() => video.evaluate(v => v.played.length > 0 && v.played.end(0) - v.played.start(0))).toBeGreaterThan(0.05);
    await seekTo(page, 540);
    await expect.poll(() => readState().progress?.[ep1Id]?.position || 0).toBeGreaterThanOrEqual(539);
    await page.mouse.move(200, 200);
    await page.getByRole('button', { name: 'Next episode', exact: true }).click();
    await expect.poll(() => readState().progress?.[ep1Id]?.completed).toBe(true);
    expect(readState().progress[ep1Id].manual).toBe(false);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Profile: head' })).toBeVisible();

    // 3. Set "Count as watched near the end" to Off and verify it persists across reload.
    await page.getByRole('button', { name: 'Profile: head' }).click();
    await group.getByRole('button', { name: 'Off', exact: true }).click();
    await expect(group.getByRole('button', { name: 'Off', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => readState().preferences?.nearEndMinutes).toBe(0);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Profile: head' })).toBeVisible();
    await page.getByRole('button', { name: 'Profile: head' }).click();
    await expect(group.getByRole('button', { name: 'Off', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await settings.getByRole('button', { name: 'Close settings' }).click();

    // 4. Movie with Off: seek to duration - 3 min (540 s) and go back -> NOT watched.
    await page.getByRole('button', { name: 'Open Night Ferry', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await expect.poll(() => video.evaluate(v => v.videoWidth)).toBeGreaterThan(0);
    await expect.poll(() => video.evaluate(v => v.duration)).toBeGreaterThan(700);
    await seekTo(page, 540);
    await expect.poll(() => readState().progress?.[movieBId]?.position || 0).toBeGreaterThanOrEqual(539);
    await page.mouse.move(200, 200);
    await page.getByRole('button', { name: 'Back to library (Esc)' }).click();
    await expect(page.locator('.cw', { hasText: 'Night Ferry' })).toBeVisible();
    expect(readState().progress?.[movieBId]?.completed).toBe(false);
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});
