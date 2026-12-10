const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const { manySubtitles, dir } = require('./fixtures.cjs');
const { createApp } = require('../packages/core/server');

// The web player's chrome and panels: fullscreen icon, the settings menu with quality, subtitle lists that hold up with
// many tracks, the top-right actions and full-width menu rows.
test('player panels: fullscreen icon, quality menu, long subtitle lists, actions and full-width rows', async () => {
  const { file, count } = await manySubtitles(), root = await fs.mkdtemp(path.join(dir, 'player-panels-'));
  const media = path.join(root, 'media'); await fs.mkdir(media);
  await fs.copyFile(file, path.join(media, 'Babel Archive (2021).mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} }, watchLibrary: false });
  let browser;
  try {
    await app.createUser('head', 'fixture-panels', 'admin');
    await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    // Polish subtitles are this account's language, so they lead the list.
    const base = `http://127.0.0.1:${server.address().port}`, headers = { 'content-type': 'application/json', 'x-matro': '1', origin: base };
    const login = await fetch(`${base}/api/login`, { method: 'POST', headers, body: JSON.stringify({ username: 'head', password: 'fixture-panels' }) });
    const cookie = login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    expect((await fetch(`${base}/api/state`, { method: 'PUT', headers: { ...headers, cookie }, body: JSON.stringify({ preferences: { trackDefaults: { subtitleLanguage: 'pl', subtitles: 'off' } } }) })).ok).toBe(true);
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}` };
    delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await browser.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].show(); });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.getByLabel('Username', { exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('fixture-panels');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Open Babel Archive', exact: true }).click();
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    const video = page.locator('video');
    await expect.poll(() => video.evaluate(v => v.videoWidth)).toBeGreaterThan(0);

    // No container or codec in the chrome: the settings button names the picture size as it plays.
    await expect(page.locator('.player-top')).not.toContainText(/MKV|AAC|H264|HEVC/i);
    await expect(page.locator('#quality-badge')).toHaveText('SD');

    // Fullscreen swaps to the exit icon and label, and back on Escape.
    const fullscreen = page.locator('#fullscreen-button');
    await expect(fullscreen).toHaveAttribute('aria-label', 'Fullscreen (F)');
    await fullscreen.click();
    await expect(page.locator('body')).toHaveClass(/fullscreen/);
    await expect(fullscreen).toHaveAttribute('aria-label', 'Exit fullscreen (F)');
    const exitIcon = await fullscreen.innerHTML();
    await page.keyboard.press('Escape');
    await expect(page.locator('body')).not.toHaveClass(/fullscreen/);
    await expect(fullscreen).toHaveAttribute('aria-label', 'Fullscreen (F)');
    expect(await fullscreen.innerHTML()).not.toBe(exitIcon);

    // Settings: quality, speed and the sleep timer; every row runs the full width of the panel.
    await page.getByRole('button', { name: 'Playback settings', exact: true }).click();
    const panel = page.locator('.tracks-panel');
    await expect(panel).toHaveAttribute('aria-label', 'Playback settings');
    const rowsFill = () => panel.evaluate(el => [...el.querySelectorAll('.menu-row')].every(row => Math.abs(row.getBoundingClientRect().width - el.clientWidth) < 1));
    expect(await rowsFill()).toBe(true);
    await page.getByRole('button', { name: /^Quality/ }).click();
    await expect(page.locator('[data-quality="auto"]')).toHaveAttribute('aria-pressed', 'true');
    expect(await rowsFill()).toBe(true);
    const source = await video.getAttribute('src');
    await page.locator('[data-quality="480p"]').click();
    await expect(page.locator('[data-quality="480p"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(video).not.toHaveAttribute('src', source);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: /^Quality 480p/ })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Playback settings', exact: true })).toBeFocused();

    // Subtitles: Off first, the account's language next, repeats folded, a filter, and arrow keys that never seek.
    await page.getByRole('button', { name: 'Audio and subtitles', exact: true }).click();
    const list = page.locator('#subtitle-list'), off = list.locator('[data-subtitle="off"]');
    // Opening focuses the current audio track; Right moves to the subtitle list's current choice.
    await expect(page.locator('[data-audio="1"]')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(off).toBeFocused();
    await expect(page.getByRole('searchbox', { name: 'Filter subtitles' })).toHaveAttribute('placeholder', `Filter ${count} subtitles`);
    const languages = await list.locator('.track-group').evaluateAll(groups => groups.map(g => g.dataset.language));
    expect(languages.slice(0, 2)).toEqual(['pl', 'en']);
    expect(languages.at(-1)).toBe('und');
    await expect(list.locator('[data-unfold="en"]')).toHaveText('1 more English');
    await expect(list.locator('.track-group[data-language="en"] .row-meta')).toHaveText(['Default', 'SDH', 'Forced']);
    await list.locator('[data-unfold="en"]').click();
    await expect(list.locator('.track-group[data-language="en"] [data-subtitle]')).toHaveCount(4);
    await off.focus();
    const position = await video.evaluate(v => v.currentTime);
    await page.keyboard.press('ArrowDown');
    await expect(list.locator('.track-group[data-language="pl"] [data-subtitle]').first()).toBeFocused();
    await page.keyboard.press('ArrowRight');
    expect(Math.abs(await video.evaluate(v => v.currentTime) - position)).toBeLessThan(3);
    await page.keyboard.press('Enter');
    await expect(list.locator('.track-group[data-language="pl"] [data-subtitle]').first()).toHaveAttribute('aria-pressed', 'true');
    await expect(off).toHaveAttribute('aria-pressed', 'false');
    // Typing on the list jumps to the filter.
    await page.keyboard.type('chi');
    await expect(page.getByRole('searchbox', { name: 'Filter subtitles' })).toHaveValue('chi');
    await expect(list.locator('[data-subtitle]:not([data-subtitle="off"])')).toHaveCount(2);
    await page.keyboard.press('ArrowDown');
    await expect(off).toBeFocused();
    await page.getByRole('searchbox', { name: 'Filter subtitles' }).fill('zzz');
    await expect(list).toContainText('No subtitles match “zzz”.');
    await page.keyboard.press('Escape');
    await expect(page.locator('.tracks-panel')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Audio and subtitles', exact: true })).toBeFocused();

    // Top-right actions are equal round icons whose label opens on keyboard focus.
    const actions = page.locator('.player-actions .action-chip');
    const sizes = await actions.evaluateAll(buttons => buttons.map(b => [Math.round(b.getBoundingClientRect().width), Math.round(b.getBoundingClientRect().height)]));
    expect(new Set(sizes.map(String)).size).toBe(1);
    const mark = page.getByRole('button', { name: 'Mark watched', exact: true });
    await page.keyboard.press('Shift+Tab');
    await mark.focus();
    await expect.poll(() => mark.evaluate(b => b.matches(':focus-visible') && b.getBoundingClientRect().width)).toBeGreaterThan(sizes[0][0] + 20);
    await expect(mark.locator('.action-label')).toHaveCSS('opacity', '1');
    await page.screenshot({ path: 'test-results/player-panels.png' });
  } finally {
    await browser?.close();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});
