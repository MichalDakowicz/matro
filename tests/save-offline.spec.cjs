const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fixtures } = require('./fixtures.cjs');
const { dropdown } = require('./dropdown.cjs');
const { createApp } = require('../packages/core/server');
const { ffmpeg, run } = require('../packages/core/desktop/media.cjs');

// A show with three episodes in two seasons. S01E01 has two audio tracks and a subtitle; the others are plain, one with a single audio track.
async function start(name, prepare, apiLevel) {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, `${name}-`)), media = path.join(root, 'media');
  await fs.mkdir(media);
  const plain = path.join(root, 'plain.mkv');
  await run(ffmpeg, ['-y', '-v', 'error', '-i', f.mkv, '-map', '0:v', '-map', '0:a:0', '-map', '0:s', '-c', 'copy', plain]);
  await fs.copyFile(f.mkv, path.join(media, 'Northbound.S01E01.mkv'));
  await fs.copyFile(plain, path.join(media, 'Northbound.S01E02.mkv'));
  await fs.copyFile(plain, path.join(media, 'Northbound.S02E01.mkv'));
  await fs.copyFile(plain, path.join(media, 'Quiet.Isle.S01E01.mkv'));
  await prepare?.(media, f, root);
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  await app.createUser('head', 'save-offline-test', 'admin'); await library.addFolder(media);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}` };
  delete env.ELECTRON_RUN_AS_NODE;
  const browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
  const page = await browser.firstWindow();
  await browser.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].show(); });
  // Pretend to be an older server: the library answer carries that API level.
  if (apiLevel) await page.route('**/api/library*', async route => { const response = await route.fetch(); await route.fulfill({ response, json: { ...await response.json(), api: apiLevel } }); });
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

    // Audio: the first episode has two tracks, so the group shows. Chips toggle like the subtitles, and one always stays picked.
    const audio = dialog.getByRole('group', { name: 'Audio tracks to save' }), tally = dialog.getByRole('heading', { name: /^Audio/ });
    const english = audio.getByRole('button', { name: 'English · Original mix' }), polish = audio.getByRole('button', { name: 'Polish · Dub' });
    await expect(audio.getByRole('button')).toHaveCount(2);
    await expect(english).toHaveAttribute('aria-pressed', 'true');
    await expect(polish).toHaveAttribute('aria-pressed', 'false');
    await expect(tally.filter({ hasText: '1 selected' })).toBeVisible();
    await english.click(); // the only one picked stays picked
    await expect(english).toHaveAttribute('aria-pressed', 'true');
    await polish.click();
    await expect(tally.filter({ hasText: '2 selected' })).toBeVisible();
    await english.click();
    await expect(english).toHaveAttribute('aria-pressed', 'false');
    await polish.click(); // now the only one
    await expect(polish).toHaveAttribute('aria-pressed', 'true');
    await english.click();
    await expect(english).toHaveAttribute('aria-pressed', 'true');

    // Subtitles: a chip per language that toggles, the way every multiple choice here works.
    const captions = dialog.getByRole('group', { name: 'Subtitles to save' }).getByRole('button', { name: 'English' });
    await expect(captions).toHaveAttribute('aria-pressed', 'true');
    await captions.click();
    await expect(captions).toHaveAttribute('aria-pressed', 'false');
    await captions.click();

    // A 360p picture has no smaller tier to offer, so the resolution is plain text with its size, not a dropdown.
    await expect(dialog.locator('select[aria-label="Resolution"]')).toHaveCount(0);
    await expect(dialog.locator('.save-value')).toHaveText(/^Original · 360p · \d+(\.\d)? (MB|GB)$/);

    await dialog.getByRole('button', { name: 'Start download' }).click();
    await expect(dialog).toHaveCount(0);
    // Only the ticked episode was saved, with both audio tracks (the player's own start first) and its English subtitle.
    const saved = () => page.evaluate(async () => {
      const ids = (await window.matro.load()).items.filter(item => /Northbound/.test(item.path)).map(item => item.id);
      const left = await window.matro.offlineUnsaved(ids), done = ids.find(id => !left.includes(id));
      const info = done && (await window.matro.savedPlayback(done))?.info;
      return { left: left.length, audio: info?.audio.map(track => track.language), subtitles: info?.subtitles.length };
    });
    await expect.poll(saved, { timeout: 60000 }).toEqual({ left: 2, audio: ['en', 'pl'], subtitles: 1 });

    // Playing the saved copy where the browser cannot switch audio tracks: only the first is offered, and the panel says so.
    const tracks = () => page.getByRole('button', { name: 'Audio and subtitles', exact: true });
    const replay = async () => {
      const play = page.getByRole('button', { name: /^Play/ }).first();
      if (!await play.isVisible()) {
        await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
      }
      await play.click();
      await tracks().click();
    };
    await replay();
    const panel = page.getByRole('region', { name: 'Audio and subtitles' });
    await expect(panel.locator('[data-audio]')).toHaveCount(1);
    await expect(panel.getByText('This browser plays the first saved audio track only.')).toBeVisible();
    for (let i = 0; i < 3 && await page.locator('.player-layout').count(); i++) await page.keyboard.press('Escape');
    await expect(page.locator('.player-layout')).toHaveCount(0);

    // Where the browser has audioTracks, every saved track is offered and picking one enables it without reloading.
    await page.evaluate(() => {
      const list = [{ enabled: true }, { enabled: false }];
      Object.defineProperty(HTMLMediaElement.prototype, 'audioTracks', { configurable: true, get() { return list; } });
      window.fakeAudioTracks = list;
    });
    await replay();
    await expect(panel.locator('[data-audio]')).toHaveCount(2);
    await expect(panel.getByText('This browser plays the first saved audio track only.')).toHaveCount(0);
    await panel.getByRole('button', { name: /Polish/ }).click();
    await expect(panel.getByRole('button', { name: /Polish/ })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => page.evaluate(() => window.fakeAudioTracks.map(track => track.enabled))).toEqual([false, true]);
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

// A show whose episodes carry exactly two text subtitles, to save one of two, none of two, and to come back after a partial save.
const twoSubtitles = async (media, f, root) => {
  for (const [lang, n] of [['eng', 1], ['pol', 2]]) await fs.writeFile(path.join(root, `${lang}.srt`), `1\n00:00:00,100 --> 00:00:02,000\nLine ${n}\n`);
  for (const n of [1, 2, 3]) await run(ffmpeg, ['-y', '-v', 'error', '-i', f.mkv, '-i', path.join(root, 'eng.srt'), '-i', path.join(root, 'pol.srt'), '-map', '0:v', '-map', '0:a:0', '-map', '1', '-map', '2',
    '-vf', 'scale=1280:720', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'copy', '-c:s', 'srt', '-metadata:s:s:0', 'language=eng', '-metadata:s:s:1', 'language=pol', path.join(media, `Pair.S01E0${n}.mkv`)]);
};
const savedOf = (page, name) => () => page.evaluate(async group => {
  const items = (await window.matro.load()).items.filter(item => item.kind === 'show' && item.group === group);
  const out = {};
  for (const item of items) {
    const copy = await window.matro.savedPlayback(item.id);
    if (copy) out[`E${String(item.episode).padStart(2, '0')}`] = { subtitles: copy.info.subtitles.length, quality: copy.info.offlineQuality };
  }
  return out;
}, name);

test('Save offline keeps the picked subtitles on every episode, none when none are picked, and reopens after a partial save', async () => {
  // Temporary directories can contain episode-like text before the file name.
  const { page, close } = await start('save-pairs-E3', twoSubtitles);
  try {
    await page.evaluate(() => window.matroTheme.set('dark'));
    await page.getByRole('button', { name: 'Shows', exact: true }).click();
    await page.getByRole('button', { name: 'Open Pair', exact: true }).click();
    await page.getByRole('button', { name: 'Save episode offline', exact: true }).click();
    let dialog = page.getByRole('dialog', { name: 'Save offline' });
    // Both subtitles start picked; the season holding the ticked episode is open.
    const captions = () => dialog.getByRole('group', { name: 'Subtitles to save' });
    await expect(captions().getByRole('button', { pressed: true })).toHaveCount(2);
    await expect(dialog.getByRole('checkbox', { name: /S1 E1/ })).toBeVisible();
    await dialog.getByRole('checkbox', { name: /S1 E2/ }).check();
    await captions().getByRole('button', { name: 'Polish' }).click();
    await expect(dialog.getByRole('heading', { name: /^Subtitles/ })).toContainText('1 selected');
    // 720p pictures: Original and 480p only, never the 720p or 1080p tier. Escape closes the list, not the dialog.
    const size = dropdown(dialog.locator('select[aria-label="Resolution"]'));
    await expect(size.select.locator('option')).toHaveCount(2);
    await expect(size.trigger).toHaveText(/^Original · 720p · \d+(\.\d)? (MB|GB)$/);
    await expect(size.select.locator('option[value="480p"]')).toHaveText(/^480p · \d+(\.\d)? (MB|GB)$/);
    await size.trigger.focus(); await page.keyboard.press('Enter');
    await expect(size.list).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(size.list).toBeHidden();
    await expect(dialog).toBeVisible();
    await size.pickValue('480p');
    await size.expectValue('480p');
    await dialog.getByRole('button', { name: 'Start download' }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(savedOf(page, 'Pair'), { timeout: 60000 }).toEqual({ E01: { subtitles: 1, quality: '480p' }, E02: { subtitles: 1, quality: '480p' } });

    // Back again at phone width: the saved episodes are marked, the third is the only one left, and nothing overflows.
    await page.setViewportSize({ width: 375, height: 700 });
    await page.getByRole('button', { name: 'More save options' }).click();
    await page.getByRole('menuitem', { name: /^Save/ }).first().click();
    dialog = page.getByRole('dialog', { name: 'Save offline' });
    await expect(dialog.getByText('Saved', { exact: true }).first()).toBeVisible();
    await expect(dialog.getByRole('checkbox', { name: /S1 E1/ })).toBeDisabled();
    await expect(dialog.getByRole('heading', { name: /Episodes/ })).toContainText('1 selected');
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await captions().getByRole('button', { name: 'English' }).click();
    await captions().getByRole('button', { name: 'Polish' }).click();
    await expect(dialog.getByRole('heading', { name: /^Subtitles/ })).toContainText('None');
    await expect(dialog.getByRole('button', { name: 'Start download' })).toBeInViewport();
    await dialog.getByRole('button', { name: 'Start download' }).click();
    await expect.poll(savedOf(page, 'Pair'), { timeout: 60000 }).toEqual({ E01: { subtitles: 1, quality: '480p' }, E02: { subtitles: 1, quality: '480p' }, E03: { subtitles: 0, quality: 'original' } });
  } finally { await close(); }
});

test('a dropdown is named by its label, follows its select, skips disabled options and closes with its page', async () => {
  const { page, close } = await start('dropdown-sync');
  try {
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', `<div id="lab" style="position:fixed;top:120px;left:40px;z-index:5;background:var(--panel);padding:16px">
        <label>Wrapped <select id="w"><option>One</option><option disabled>Two</option><optgroup label="Group"><option>Three</option></optgroup></select></label>
        <label for="f">Linked</label><select id="f"><option value="a">Alpha</option><option value="b">Beta</option></select>
        <button id="stub">stub</button></div>`);
    });
    const wrapped = dropdown(page.locator('#w')), linked = dropdown(page.locator('#f'));
    await expect(wrapped.trigger).toHaveAccessibleName('Wrapped: One');
    await expect(linked.trigger).toHaveAccessibleName('Linked: Alpha');
    // A click on a label tied by `for` reaches the visible control, and a second one closes it again.
    await page.getByText('Linked', { exact: true }).click();
    await expect(linked.list).toBeVisible();
    await expect(linked.list).toHaveAccessibleName('Linked');
    await page.getByText('Linked', { exact: true }).click();
    await expect(linked.list).toBeHidden();
    // Arrows never land on a disabled option, and groups are labelled.
    await wrapped.trigger.focus(); await page.keyboard.press('ArrowDown');
    await expect(wrapped.list.getByRole('group', { name: 'Group' })).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await expect(wrapped.option('Three')).toHaveClass(/active/);
    await page.keyboard.press('ArrowUp');
    await expect(wrapped.option('One')).toHaveClass(/active/);
    // The select changes under it while open: the list and the trigger follow.
    await page.evaluate(() => { const select = document.querySelector('#w'); select.insertAdjacentHTML('afterbegin', '<option>Zero</option>'); select.value = 'Three'; });
    await expect(wrapped.option('Zero')).toBeVisible();
    await expect(wrapped.trigger).toHaveText('Three');
    await expect(wrapped.option('Three')).toHaveAttribute('aria-selected', 'true');
    await page.evaluate(() => { document.querySelector('#w').disabled = true; });
    await expect(wrapped.list).toBeHidden();
    // Its markup being replaced while open leaves nothing open and nothing listening.
    await linked.trigger.click(); await expect(linked.list).toBeVisible();
    await page.evaluate(() => document.querySelector('#lab').remove());
    await expect(page.locator('.dd-list:popover-open')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('dialog[open]')).toHaveCount(0);
  } finally { await close(); }
});

test('against a server without api 3 the audio choice is single and only the lead track is asked for', async () => {
  const { page, close } = await start('save-old-server', undefined, 2);
  try {
    // 0.9.4 reports api 2: the dialog must not offer what that server cannot keep.
    await page.getByRole('button', { name: 'Shows', exact: true }).click();
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    const asked = [];
    page.on('request', request => { if (/\/offline(\/file)?\?/.test(request.url())) asked.push(new URL(request.url()).searchParams.get('audio')); });
    await page.getByRole('button', { name: 'Save episode offline', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Save offline' });
    const audio = dialog.getByRole('group', { name: 'Audio tracks to save' });
    const english = audio.getByRole('button', { name: 'English · Original mix' }), polish = audio.getByRole('button', { name: 'Polish · Dub' });
    await polish.click();
    await expect(polish).toHaveAttribute('aria-pressed', 'true');
    await expect(english).toHaveAttribute('aria-pressed', 'false'); // choosing one replaces the other
    await expect(dialog.getByRole('heading', { name: /^Audio/ })).not.toContainText('selected');
    await dialog.getByRole('button', { name: 'Start download' }).click();
    await expect.poll(() => page.evaluate(async () => {
      const ids = (await window.matro.load()).items.filter(item => /Northbound/.test(item.path)).map(item => item.id);
      const left = await window.matro.offlineUnsaved(ids), done = ids.find(id => !left.includes(id));
      return done && (await window.matro.savedPlayback(done))?.info.audio.map(track => track.language);
    }), { timeout: 60000 }).toEqual(['pl']);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every(value => /^\d+$/.test(value))).toBe(true); // never a comma list
  } finally { await close(); }
});

test('a 4K source offers 1440p between Original and 1080p, but not to a server below api 3', async () => {
  // S01E01 becomes 3840x2160, keeping its audio and subtitle tracks.
  const uhd = async (media, f, root) => {
    const out = path.join(root, 'uhd.mkv');
    await run(ffmpeg, ['-y', '-v', 'error', '-i', f.mkv, '-map', '0', '-vf', 'scale=3840:2160', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'copy', '-c:s', 'copy', out]);
    await fs.copyFile(out, path.join(media, 'Northbound.S01E01.mkv'));
  };
  for (const [apiLevel, expected] of [[undefined, ['Original', '1440p', '1080p', '720p', '480p']], [2, ['Original', '1080p', '720p', '480p']]]) {
    const { page, close } = await start('save-uhd', uhd, apiLevel);
    try {
      await page.getByRole('button', { name: 'Shows', exact: true }).click();
      await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
      await page.getByRole('button', { name: 'Save episode offline', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Save offline' });
      const resolution = dropdown(dialog.getByLabel('Resolution'));
      await resolution.trigger.click();
      await expect(resolution.list.getByRole('option')).toHaveText(expected.map(label => new RegExp('^' + label)));
      if (!apiLevel) { // the 1440p copy is asked for by name and arrives
        const asked = page.waitForRequest(request => /\/offline(\/file)?\?/.test(request.url()) && new URL(request.url()).searchParams.get('quality') === '1440p');
        await resolution.list.getByRole('option', { name: /^1440p/ }).click();
        await dialog.getByRole('button', { name: 'Start download' }).click();
        await asked;
      }
    } finally { await close(); }
  }
});
