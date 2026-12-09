const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fixtures } = require('./fixtures.cjs');
const { dropdown } = require('./dropdown.cjs');
const { createApp } = require('../packages/core/server');
const { ffmpeg, run } = require('../packages/core/desktop/media.cjs');

// A show with three episodes in two seasons. S01E01 has two audio tracks and a subtitle; the others are plain, one with a single audio track.
async function start(name) {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, `${name}-`)), media = path.join(root, 'media');
  await fs.mkdir(media);
  const plain = path.join(root, 'plain.mkv');
  await run(ffmpeg, ['-y', '-v', 'error', '-i', f.mkv, '-map', '0:v', '-map', '0:a:0', '-map', '0:s', '-c', 'copy', plain]);
  await fs.copyFile(f.mkv, path.join(media, 'Northbound.S01E01.mkv'));
  await fs.copyFile(plain, path.join(media, 'Northbound.S01E02.mkv'));
  await fs.copyFile(plain, path.join(media, 'Northbound.S02E01.mkv'));
  await fs.copyFile(plain, path.join(media, 'Quiet.Isle.S01E01.mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  await app.createUser('head', 'save-offline-test', 'admin'); await library.addFolder(media);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}` };
  delete env.ELECTRON_RUN_AS_NODE;
  const browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
  const page = await browser.firstWindow();
  await browser.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].show(); });
  await page.getByLabel('Username', { exact: true }).fill('head');
  await page.getByLabel('Password', { exact: true }).fill('save-offline-test');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  const close = async () => {
    await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  };
  return { page, close };
}

test('a dropdown opens from the keyboard and the mouse, picks, and gives focus back', async () => {
  const { page, close } = await start('dropdown');
  try {
    await page.evaluate(() => window.matroTheme.set('dark'));
    await page.getByRole('button', { name: 'Shows', exact: true }).click();
    const sort = dropdown(page.locator('select[data-browse-option="sort"]'));
    await expect(sort.trigger).toHaveText(/Title/);
    await expect(page.locator('select').first()).toBeHidden();

    // Keyboard: ArrowDown opens on the current value, arrows/Home/End move, type-ahead jumps, Enter picks.
    await sort.trigger.focus();
    await page.keyboard.press('ArrowDown');
    await expect(sort.list).toBeVisible();
    await expect(sort.trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(sort.option('Title')).toHaveClass(/active/);
    await page.keyboard.press('ArrowDown');
    await expect(sort.option('Date added')).toHaveClass(/active/);
    await page.keyboard.press('End');
    await expect(sort.option('Rating')).toHaveClass(/active/);
    await page.keyboard.press('Home');
    await expect(sort.option('Title')).toHaveClass(/active/);
    await page.keyboard.type('y');
    await expect(sort.option('Year')).toHaveClass(/active/);
    await page.keyboard.press('Enter');
    await expect(sort.list).toBeHidden();
    await expect(sort.trigger).toBeFocused();
    await expect(sort.trigger).toHaveText(/Year/);
    await sort.expectValue('year');

    // Escape closes without picking and keeps focus; so does a click outside.
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    await expect(sort.list).toBeHidden();
    await expect(sort.trigger).toBeFocused();
    await sort.expectValue('year');
    await sort.trigger.click();
    await expect(sort.list).toBeVisible();
    await page.locator('.page-title').click();
    await expect(sort.list).toBeHidden();

    // The list drops straight under the control it belongs to: left edges line up, with a small gap.
    await sort.trigger.click();
    const pill = await page.locator('.select-pill', { has: sort.trigger }).boundingBox(), under = await sort.list.boundingBox();
    expect(Math.abs(under.x - pill.x)).toBeLessThanOrEqual(2);
    expect(under.y - (pill.y + pill.height)).toBeGreaterThanOrEqual(0); expect(under.y - (pill.y + pill.height)).toBeLessThanOrEqual(12);
    expect(under.width).toBeGreaterThanOrEqual(pill.width - 2);
    await page.keyboard.press('Escape');

    // Mouse: click the pill, click an option.
    await sort.pick('Rating');
    await sort.expectValue('rating');
    await expect(sort.trigger).toHaveText(/Rating/);
    await expect(sort.trigger).toBeFocused();
    expect(await sort.trigger.getAttribute('aria-haspopup')).toBe('listbox');
    await expect(page.locator('select[data-browse-option="sort"]')).toHaveCount(1);

    // At phone width the list stays inside the screen.
    await page.setViewportSize({ width: 375, height: 800 });
    await sort.trigger.click();
    const box = await sort.list.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(375);
    await page.keyboard.press('Escape');
  } finally { await close(); }
});

test('Escape closes an open dropdown first, in settings too', async () => {
  const { page, close } = await start('dropdown-settings');
  try {
    await page.getByRole('button', { name: /^Profile: head/ }).click();
    const settings = page.getByRole('dialog', { name: 'Profile and settings' });
    await settings.getByRole('navigation').getByRole('button', { name: 'Playback', exact: true }).click();
    const audio = dropdown(settings.locator('select[aria-label="Preferred audio language"]'));
    await audio.trigger.scrollIntoViewIfNeeded();
    await audio.trigger.focus(); await page.keyboard.press('Enter');
    await expect(audio.list).toBeVisible();
    await page.keyboard.type('pol');
    await expect(audio.option('Polish')).toHaveClass(/active/);
    await page.keyboard.press('Escape');
    await expect(audio.list).toBeHidden();
    await expect(settings).toBeVisible();
    await expect(audio.trigger).toBeFocused();
    await audio.pick('Polish');
    await audio.expectValue('pl');
    await page.keyboard.press('Escape');
    await expect(settings).toBeHidden();
  } finally { await close(); }
});

test('Save offline picks episodes, subtitles and audio with the shared dropdown', async () => {
  const { page, close } = await start('save-dialog');
  try {
    await page.evaluate(() => window.matroTheme.set('dark'));
    await page.getByRole('button', { name: 'Shows', exact: true }).click();
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'Save episode offline', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Save offline' });

    // The episode picker lists the whole show, with this episode ticked and the other season collapsed.
    const episodes = dialog.locator('.save-group').filter({ has: page.getByRole('heading', { name: /Episodes/ }) });
    await expect(episodes.getByRole('heading', { name: /1 selected/ })).toBeVisible();
    await expect(dialog.getByRole('checkbox', { name: /S1 E1/ })).toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: /S1 E2/ })).not.toBeChecked();
    const second = dialog.getByRole('button', { name: /Season 2/ });
    await expect(second).toHaveAttribute('aria-expanded', 'false');
    await dialog.getByRole('checkbox', { name: 'Season 2', exact: true }).check();
    await expect(episodes.getByRole('heading', { name: /2 selected/ })).toBeVisible();
    await dialog.getByRole('button', { name: 'All', exact: true }).click();
    await expect(episodes.getByRole('heading', { name: /3 selected/ })).toBeVisible();
    await dialog.getByRole('button', { name: 'None', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Start download' })).toBeDisabled();
    await dialog.getByRole('checkbox', { name: /S1 E1/ }).check();

    // Audio: the first episode has two tracks, so the group shows and takes one choice.
    const audio = dialog.getByRole('radiogroup', { name: 'Audio track' });
    await expect(audio.getByRole('radio')).toHaveCount(2);
    await expect(audio.getByRole('radio', { name: 'English · Original mix' })).toHaveAttribute('aria-checked', 'true');
    await audio.getByRole('radio', { name: 'Polish · Dub' }).click();
    await expect(audio.getByRole('radio', { name: 'Polish · Dub' })).toHaveAttribute('aria-checked', 'true');
    await expect(audio.getByRole('radio', { name: 'English · Original mix' })).toHaveAttribute('aria-checked', 'false');

    // Subtitles: a chip per language that toggles, the way every multiple choice here works.
    const english = dialog.getByRole('group', { name: 'Subtitles to save' }).getByRole('button', { name: 'English' });
    await expect(english).toHaveAttribute('aria-pressed', 'true');
    await english.click();
    await expect(english).toHaveAttribute('aria-pressed', 'false');
    await english.click();

    // The size is a dropdown; Escape closes its list, not the dialog.
    const size = dropdown(dialog.locator('select[aria-label="Resolution"]'));
    await expect(size.trigger).toHaveText(/^Original · 360p · \d+(\.\d)? (MB|GB)$/);
    await expect(size.select.locator('option[value="480p"]')).toHaveText(/^480p · \d+(\.\d)? (MB|GB)$/);
    await size.trigger.focus(); await page.keyboard.press('Enter');
    await expect(size.list).toBeVisible();
    await expect(size.list).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(size.list).toBeHidden();
    await expect(dialog).toBeVisible();
    await size.pickValue('720p');
    await size.expectValue('720p');

    await dialog.getByRole('button', { name: 'Start download' }).click();
    await expect(dialog).toHaveCount(0);
    // Only the ticked episode was saved, with the Polish dub and its English subtitle.
    const saved = () => page.evaluate(async () => {
      const ids = (await window.matro.load()).items.filter(item => /Northbound/.test(item.path)).map(item => item.id);
      const left = await window.matro.offlineUnsaved(ids), done = ids.find(id => !left.includes(id));
      const info = done && (await window.matro.savedPlayback(done))?.info;
      return { left: left.length, audio: info?.audio.map(track => track.language), subtitles: info?.subtitles.length };
    });
    await expect.poll(saved, { timeout: 60000 }).toEqual({ left: 2, audio: ['pl'], subtitles: 1 });
  } finally { await close(); }
});

test('Save offline leaves out the audio choice when the file has one track, and lists every episode from the whole-show action', async () => {
  const { page, close } = await start('save-single');
  try {
    await page.evaluate(() => window.matroTheme.set('light'));
    await page.getByRole('button', { name: 'Shows', exact: true }).click();
    await page.getByRole('button', { name: 'Open Quiet Isle', exact: true }).click();
    await page.getByRole('button', { name: 'Save episode offline', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Save offline' });
    await expect(dialog.getByRole('heading', { name: 'Subtitles' })).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'Audio' })).toHaveCount(0);
    await expect(dialog.getByRole('radiogroup')).toHaveCount(0);
    await expect(dialog.getByRole('heading', { name: /Episodes/ })).toHaveCount(0); // a one-episode show has nothing to pick
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    await page.getByRole('button', { name: 'Close details', exact: true }).click();
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.getByRole('button', { name: 'More save options' }).click();
    await page.getByRole('menuitem', { name: /^Save all episodes/ }).click();
    const all = page.getByRole('dialog', { name: 'Save offline' });
    await expect(all.getByRole('heading', { name: /3 selected/ })).toBeVisible();
    // Phone width keeps the Start button on screen and the dialog inside it.
    await page.setViewportSize({ width: 375, height: 700 });
    const box = await all.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(375);
    await expect(all.getByRole('button', { name: 'Start download' })).toBeInViewport();
    await page.keyboard.press('Escape');
  } finally { await close(); }
});
