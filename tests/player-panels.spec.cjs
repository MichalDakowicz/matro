const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const { manySubtitles, narrowRows, dir } = require('./fixtures.cjs');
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
    // A panel opened while the file is still being inspected fills in once its tracks are known.
    let release; const held = new Promise(resolve => { release = resolve; });
    await page.route(/\/api\/items\/[^/]+\/info/, async route => { await held; await route.continue(); });
    await page.getByRole('button', { name: 'Play now', exact: true }).click();
    await page.getByRole('button', { name: 'Audio and subtitles', exact: true }).click();
    await expect(page.locator('.tracks-panel [data-audio]')).toHaveCount(0);
    release();
    await expect(page.locator('.tracks-panel [data-audio]')).toHaveCount(2);
    await expect(page.locator('#subtitle-list [data-subtitle="off"]')).toBeVisible();
    await page.keyboard.press('Escape');
    const video = page.locator('video');
    await expect.poll(() => video.evaluate(v => v.videoWidth)).toBeGreaterThan(0);

    // No container or codec in the chrome: the settings button names the picture size as it plays.
    await expect(page.locator('.player-top')).not.toContainText(/MKV|AAC|H264|HEVC/i);
    await expect(page.locator('#quality-badge')).toHaveText('720p');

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

    // Settings: quality, speed and the sleep timer; every row spans the panel at one inset.
    await page.getByRole('button', { name: 'Playback settings', exact: true }).click();
    const panel = page.locator('.tracks-panel');
    await expect(panel).toHaveAttribute('aria-label', 'Playback settings');
    const rowsFill = async () => { expect(await narrowRows(page)).toEqual([]); expect(await panel.locator('.menu-row').evaluateAll(rows => rows.every(row => getComputedStyle(row).borderRadius === '10px'))).toBe(true); };
    await rowsFill();
    await page.getByRole('button', { name: /^Quality/ }).click();
    await expect(page.locator('[data-quality="auto"]')).toHaveAttribute('aria-pressed', 'true');
    // Original names its size and leads; no tier repeats it; Auto comes last.
    await expect(panel.locator('[data-quality] .row-label')).toHaveText(['Original · 720p', '480p', 'Auto']);
    await rowsFill();
    const source = await video.getAttribute('src');
    await page.locator('[data-quality="480p"]').click();
    await expect(page.locator('[data-quality="480p"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(video).not.toHaveAttribute('src', source);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: /^Quality 480p/ })).toBeFocused();
    await page.getByRole('button', { name: /^Sleep timer/ }).click();
    await expect(panel.locator('[data-sleep]').first()).toBeVisible();
    await rowsFill();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^Speed/ }).click();
    await rowsFill();
    await page.keyboard.press('Escape');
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
    // Grouped, folded and audio rows highlight across the whole column, not just their text.
    await expect(list.locator('[data-unfold]').first()).toBeVisible();
    await rowsFill();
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

    // Picking in a long list scrolled down updates the rows in place: the same panel node, the same scroll, the check moves
    // and focus stays on the row. The settings menus work the same way.
    await page.getByRole('button', { name: 'Audio and subtitles', exact: true }).click();
    const subtitles = page.locator('#subtitle-list'), last = subtitles.locator('[data-subtitle]:not([disabled])').last();
    await page.evaluate(() => { window.panelNode = document.querySelector('.tracks-panel'); });
    await last.scrollIntoViewIfNeeded();
    const scrolled = await subtitles.evaluate(el => el.scrollTop);
    expect(scrolled).toBeGreaterThan(100);
    await last.click();
    await expect(last).toHaveAttribute('aria-pressed', 'true');
    await expect(subtitles.locator('[aria-pressed="true"]')).toHaveCount(1);
    await page.waitForTimeout(500);
    expect(await subtitles.evaluate(el => el.scrollTop)).toBe(scrolled);
    expect(await page.evaluate(() => window.panelNode === document.querySelector('.tracks-panel'))).toBe(true);
    await expect(last).toBeFocused();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Playback settings', exact: true }).click();
    await page.getByRole('button', { name: /^Speed/ }).click();
    await page.evaluate(() => { window.panelNode = document.querySelector('.tracks-panel'); });
    await page.locator('[data-speed="1.5"]').click();
    await expect(page.locator('[data-speed="1.5"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-speed="1"]')).toHaveAttribute('aria-pressed', 'false');
    expect(await page.evaluate(() => window.panelNode === document.querySelector('.tracks-panel'))).toBe(true);
    await page.locator('[data-speed="1"]').click();
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    await expect(page.locator('.tracks-panel')).toHaveCount(0);

    // Panel buttons keep their keys: arrows, F and M from a stepper neither seek, go fullscreen nor mute.
    await page.getByRole('button', { name: 'Audio and subtitles', exact: true }).click();
    await page.getByRole('button', { name: /^Timing & style/ }).click();
    const later = page.getByRole('button', { name: 'Subtitles later by 0.1 seconds' });
    await later.focus();
    const before = await video.evaluate(v => v.currentTime);
    for (const key of ['ArrowRight', 'ArrowLeft', 'f', 'm']) await page.keyboard.press(key);
    expect(Math.abs(await video.evaluate(v => v.currentTime) - before)).toBeLessThan(1.5);
    await expect(page.locator('body')).not.toHaveClass(/fullscreen/);
    expect(await video.evaluate(v => v.muted)).toBe(false);
    await expect(later).toBeFocused();
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    await expect(page.locator('.tracks-panel')).toHaveCount(0);

    // A narrow stage (Up next docked beside it) keeps the whole Audio & subtitles panel inside it, re-anchored as it narrows.
    await page.setViewportSize({ width: 1024, height: 700 });
    await page.getByRole('button', { name: 'Audio and subtitles', exact: true }).click();
    await page.locator('.stage').evaluate(stage => { stage.style.transition = 'none'; stage.style.right = '376px'; });
    await expect.poll(() => page.evaluate(() => {
      const s = document.querySelector('.stage').getBoundingClientRect(), p = document.querySelector('.tracks-panel').getBoundingClientRect(), a = document.querySelector('[data-audio]').getBoundingClientRect();
      return p.left >= s.left + 8 && p.right <= s.right && a.left >= p.left && a.right <= p.right && a.width > 200;
    })).toBe(true);
    // Stacked: audio above subtitles, every row still the column's full width.
    await expect.poll(() => page.locator('.track-columns').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(1);
    await rowsFill();
    await page.locator('.stage').evaluate(stage => { stage.style.right = ''; });
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1280, height: 800 });

    // Top-right actions are equal round icons that never move: a label opens over the space to the left of its icon on
    // hover or keyboard focus, and only one shows at a time.
    const actions = page.locator('.player-actions .action-chip');
    const icons = () => page.locator('.player-actions .action-icon').evaluateAll(spans => spans.map(s => { const r = s.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join(); }));
    const rest = await icons();
    expect(new Set(rest.map(r => r.split(',').slice(2).join())).size).toBe(1);
    const shown = () => page.locator('.player-actions .action-label').evaluateAll(labels => labels.filter(l => getComputedStyle(l).opacity !== '0').length);
    for (const index of [2, 1, 0, 2]) {
      const box = await actions.nth(index).locator('.action-icon').boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await expect(actions.nth(index).locator('.action-label')).toHaveCSS('opacity', '1');
      expect(await shown()).toBe(1);
      expect(await icons()).toEqual(rest);
    }
    await page.mouse.move(640, 400);
    const mark = page.getByRole('button', { name: 'Mark watched', exact: true });
    await page.keyboard.press('Shift+Tab');
    await mark.focus();
    await expect(mark.locator('.action-label')).toHaveCSS('opacity', '1');
    expect(await icons()).toEqual(rest);
    await page.screenshot({ path: 'test-results/player-panels.png' });
  } finally {
    await browser?.close();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});
