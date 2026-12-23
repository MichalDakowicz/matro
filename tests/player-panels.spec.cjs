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
    await fetch(`${base}/api/segments/manual`, { method: 'POST', headers: { ...headers, cookie }, body: JSON.stringify({ changes: [{ id: db.prepare('SELECT id FROM items').get().id, markers: [{ type: 'intro', start: 1, end: 9 }] }] }) }).then(r => expect(r.ok).toBe(true));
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
    // Opened with the mouse, the menu closes onto the stage rather than leaving its button selected.
    await expect(page.locator('.stage')).toBeFocused();

    // Subtitles: Off first, the account's language next, repeats folded, a filter that keeps its typing.
    await page.getByRole('button', { name: 'Audio and subtitles', exact: true }).focus();
    await page.keyboard.press('Enter');
    const list = page.locator('#subtitle-list'), off = list.locator('[data-subtitle="off"]');
    // Opened from the keyboard, the panel focuses the current audio track.
    await expect(page.locator('[data-audio="1"]')).toBeFocused();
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
    // Rows are reached with Tab and picked with Enter.
    await off.focus();
    await page.keyboard.press('Tab');
    await expect(list.locator('.track-group[data-language="pl"] [data-subtitle]').first()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(list.locator('.track-group[data-language="pl"] [data-subtitle]').first()).toHaveAttribute('aria-pressed', 'true');
    await expect(off).toHaveAttribute('aria-pressed', 'false');
    // The filter keeps every key it is typed: letters the player uses (C, M, Space) and arrows that move the caret.
    const filter = page.getByRole('searchbox', { name: 'Filter subtitles' }), position = await video.evaluate(v => v.currentTime);
    await filter.focus();
    await page.keyboard.type('chi m');
    await expect(filter).toHaveValue('chi m');
    for (let i = 0; i < 2; i++) await page.keyboard.press('Backspace');
    await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowRight');
    await expect(filter).toHaveValue('chi');
    expect(await video.evaluate(v => v.muted)).toBe(false);
    expect(Math.abs(await video.evaluate(v => v.currentTime) - position)).toBeLessThan(1);
    await expect(list.locator('[data-subtitle]:not([data-subtitle="off"])')).toHaveCount(2);
    await expect(off).toHaveAttribute('aria-pressed', 'false');
    await filter.fill('zzz');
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
    // A mouse pick leaves no row holding focus: the stage takes it, without a ring.
    await expect(page.locator('.stage')).toBeFocused();
    expect(await page.locator('.stage').evaluate(el => getComputedStyle(el).outlineStyle)).toBe('none');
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

    // Player keys win over whatever has focus (a menu row, a bar button, the seek bar): Space plays and pauses, arrows
    // seek and change the volume, M mutes and C turns subtitles off and back on, and focus never moves.
    await page.getByRole('button', { name: 'Pause', exact: true }).click().catch(() => {});
    await expect.poll(() => video.evaluate(v => v.paused)).toBe(true);
    await page.locator('#seek').evaluate(el => { el.value = '6'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    await expect(page.locator('#position')).toHaveText('0:06');
    const volume = page.locator('#volume-value'), toastBox = page.locator('#toast');
    const playerKeys = async target => {
      await expect(target).toBeFocused();
      await page.keyboard.press('Space'); await expect.poll(() => video.evaluate(v => v.paused)).toBe(false);
      await page.keyboard.press('Space'); await expect.poll(() => video.evaluate(v => v.paused)).toBe(true);
      await page.locator('#seek').evaluate(el => { el.value = '6'; el.dispatchEvent(new Event('change', { bubbles: true })); });
      await expect(page.locator('#position')).toHaveText('0:06');
      await page.keyboard.press('ArrowRight'); await expect(page.locator('#position')).toHaveText('0:11');
      await page.keyboard.press('ArrowLeft'); await expect(page.locator('#position')).toHaveText('0:06');
      const level = parseInt(await volume.textContent(), 10);
      await page.keyboard.press('ArrowUp'); await expect(volume).toHaveText(`${level + 5}%`);
      await page.keyboard.press('ArrowDown'); await expect(volume).toHaveText(`${level}%`);
      await page.keyboard.press('m'); await expect.poll(() => video.evaluate(v => v.muted)).toBe(true);
      await page.keyboard.press('m'); await expect.poll(() => video.evaluate(v => v.muted)).toBe(false);
      await page.keyboard.press('c'); await expect(toastBox).toHaveText('Subtitles off');
      await page.keyboard.press('c'); await expect(toastBox).toHaveText(/^Subtitles on/);
      await expect(target).toBeFocused();
      await expect(page.locator('body')).not.toHaveClass(/fullscreen/);
    };
    await page.getByRole('button', { name: 'Audio and subtitles', exact: true }).focus();
    await page.keyboard.press('Enter');
    const row = page.locator('[data-audio="1"]'), chosen = await list.locator('[aria-pressed="true"]').getAttribute('data-subtitle');
    expect(chosen).not.toBe('off');
    await playerKeys(row);
    await expect(page.locator('.tracks-panel')).toHaveCount(1);
    // C brought back the track that was on, not the first one.
    await expect(list.locator('[aria-pressed="true"]')).toHaveAttribute('data-subtitle', chosen);
    await page.keyboard.press('Escape');
    const tracksButton = page.getByRole('button', { name: 'Audio and subtitles', exact: true });
    await playerKeys(tracksButton);
    await expect(page.locator('.tracks-panel')).toHaveCount(0);
    await page.locator('#seek').focus();
    await playerKeys(page.locator('#seek'));
    // A stepper in Timing & style takes Enter but not the player's keys.
    await tracksButton.press('Enter');
    await page.getByRole('button', { name: /^Timing & style/ }).press('Enter');
    const later = page.getByRole('button', { name: 'Subtitles later by 0.1 seconds' });
    await later.focus();
    const offsetText = await page.locator('.stepper output').first().textContent();
    await page.keyboard.press('Space');
    await expect.poll(() => video.evaluate(v => v.paused)).toBe(false);
    await expect(later).toBeFocused();
    await expect(page.locator('.stepper output').first()).toHaveText(offsetText);
    await page.keyboard.press('Space');
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    await expect(page.locator('.tracks-panel')).toHaveCount(0);

    // Skip shows whenever playback is inside a segment, subtitles off or on, controls shown or idle, and not outside one.
    const skip = page.locator('#skip-segment'), onScreen = el => el.evaluate(node => node.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
    const at = time => page.locator('#seek').evaluate((el, time) => { el.value = String(time); el.dispatchEvent(new Event('change', { bubbles: true })); }, time);
    await expect(page.locator('[data-subtitle]:not([data-subtitle="off"])[aria-pressed="true"]')).toHaveCount(0);
    await at(10); await expect(skip).toBeHidden();
    await at(3); await expect(skip).toBeVisible(); await expect(skip).toHaveText(/^Skip intro/);
    await page.locator('.stage').evaluate(stage => stage.classList.add('idle'));
    expect(await onScreen(skip)).toBe(true);
    await page.locator('.stage').evaluate(stage => stage.classList.remove('idle'));
    await tracksButton.press('Enter');
    await expect.poll(() => page.evaluate(() => {
      const a = document.querySelector('#skip-segment').getBoundingClientRect(), b = document.querySelector('.tracks-panel').getBoundingClientRect();
      return a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom;
    })).toBe(true);
    expect(await onScreen(skip)).toBe(true);
    await page.keyboard.press('Escape');
    // The controls really auto-hide while it plays through the intro; the pill is still there and clickable.
    await at(1.2); await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('Space');
    await expect(page.locator('.stage.idle')).toHaveCount(1, { timeout: 8000 });
    await expect(page.locator('.player-controls')).toHaveCSS('opacity', '0.001');
    await page.screenshot({ path: path.join(root, 'skip-idle-no-subtitles.png') });
    console.log('skip screenshot', path.join(root, 'skip-idle-no-subtitles.png'));
    await expect(skip).toBeVisible(); await skip.click();
    await expect.poll(() => page.locator('#seek').evaluate(el => Number(el.value))).toBeGreaterThanOrEqual(9);
    await expect(skip).toBeHidden();
    await video.evaluate(v => v.pause());

    // Space belongs to the player, so Enter flips the Auto-skip checkbox.
    await page.getByRole('button', { name: 'Skip segment settings', exact: true }).press('Enter');
    const autoSkip = page.getByLabel('Auto-skip intros and recaps'), autoBefore = await autoSkip.isChecked();
    await autoSkip.focus();
    await page.keyboard.press('Enter');
    await expect(autoSkip).toBeChecked({ checked: !autoBefore });
    await page.keyboard.press('Enter');
    await expect(autoSkip).toBeChecked({ checked: autoBefore });
    await page.keyboard.press('Escape');
    await expect(page.locator('.tracks-panel')).toHaveCount(0);

    // Two quick C presses while the track is still loading end with subtitles off: the last press wins and the late
    // response is ignored.
    await page.locator('.stage').focus();
    await page.keyboard.press('c'); await expect(toastBox).toHaveText('Subtitles off');
    let releaseSubtitle; const subtitleHeld = new Promise(resolve => { releaseSubtitle = resolve; });
    await page.route(/\/api\/items\/[^/]+\/subtitles\//, async route => { await subtitleHeld; await route.continue(); });
    await page.keyboard.press('c'); await expect(toastBox).toHaveText(/^Subtitles on/);
    await page.keyboard.press('c'); await expect(toastBox).toHaveText('Subtitles off');
    releaseSubtitle();
    await page.waitForTimeout(800);
    await tracksButton.press('Enter');
    await expect(page.locator('#subtitle-list [data-subtitle="off"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#subtitle-caption')).toBeEmpty();
    await page.keyboard.press('Escape');
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.keyboard.press('c'); await expect(toastBox).toHaveText(/^Subtitles on/);

    // Escape closes a panel opened with the mouse before it leaves fullscreen.
    await fullscreen.click();
    await expect(page.locator('body')).toHaveClass(/fullscreen/);
    await page.getByRole('button', { name: 'Playback settings', exact: true }).click();
    await expect(page.locator('.tracks-panel')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('.tracks-panel')).toHaveCount(0);
    await expect(page.locator('body')).toHaveClass(/fullscreen/);
    await page.keyboard.press('Escape');
    await expect(page.locator('body')).not.toHaveClass(/fullscreen/);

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
