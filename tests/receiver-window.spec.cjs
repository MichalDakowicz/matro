const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fixtures } = require('./fixtures.cjs');
const { createApp } = require('../packages/core/server');
const { dragBandHoles, hitTest } = require('./window-chrome.cjs');

test('receiver has no native bars, exposes its source switch before sign-in, and enters/exits native fullscreen', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'receiver-window-'));
  const media = path.join(root, 'media'), profile = path.join(root, 'profile'); await fs.mkdir(media); await fs.mkdir(profile);
  await fs.copyFile(f.mkv, path.join(media, 'Northbound.mkv'));
  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    await app.createUser('head', 'receiver-window-test', 'admin'); await library.addFolder(media);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    await fs.writeFile(path.join(profile, 'server.json'), JSON.stringify({ url: base, enabled: true }));
    const env = { ...process.env, MATRO_USER_DATA: profile, MATRO_METADATA: 'off' }; delete env.ELECTRON_RUN_AS_NODE; delete env.MATRO_SERVER_URL;
    const launch = process.env.MATRO_EXECUTABLE ? { executablePath: process.env.MATRO_EXECUTABLE, args: [`--user-data-dir=${profile}`, '--mute-audio'] } : { args: [path.resolve(__dirname, '..')] };
    browser = await electron.launch({ ...launch, env });
    const page = await browser.firstWindow(), errors = []; page.on('pageerror', error => errors.push(error.message));
    const fullscreen = () => browser.evaluate(({ BrowserWindow }, base) => BrowserWindow.getAllWindows().find(win => win.webContents.getURL().startsWith(base)).isFullScreen(), base);
    await expect(page.getByRole('button', { name: 'Change server', exact: true })).toBeVisible();
    expect(await browser.evaluate(({ BrowserWindow, Menu }) => {
      const win = BrowserWindow.getAllWindows()[0], outer = win.getBounds(), inner = win.getContentBounds();
      return { menu: win.isMenuBarVisible(), applicationMenu: Menu.getApplicationMenu() === null, frameHeight: outer.height - inner.height };
    })).toEqual({ menu: false, applicationMenu: true, frameHeight: 0 });
    // The window buttons work on the sign-in screen, before the app script is loaded.
    const maximized = () => browser.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized());
    const wasMaximized = await maximized();
    await page.locator('.win-strip').getByRole('button', { name: 'Maximize' }).evaluate(button => button.click());
    await expect.poll(maximized).toBe(!wasMaximized);
    expect(await page.evaluate(() => Object.keys(window.matroDesktop).sort())).toEqual(['chooseSource', 'fullscreen', 'onFullscreen', 'window']);
    expect(await page.evaluate(() => [typeof require, typeof window.matroSource])).toEqual(['undefined', 'undefined']);
    const opened = browser.waitForEvent('window'); await page.getByRole('button', { name: 'Change server', exact: true }).click();
    const settings = await opened;
    await expect(settings.getByRole('button', { name: 'Use this PC', exact: true })).toBeVisible();
    await browser.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/source.html')).close());
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('receiver-window-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Change server', exact: true })).toHaveCount(0);
    // Restored window: the band drags past the page's reel, and the corner zone reaches below the resize border.
    await browser.evaluate(({ BrowserWindow }) => { const win = BrowserWindow.getAllWindows()[0]; win.unmaximize(); win.setBounds({ x: 80, y: 80, width: 1200, height: 800 }); });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1200);
    await expect(page.locator('.reel-glow')).toHaveCount(1);
    expect(await dragBandHoles(page)).toEqual([]);
    const hits = await hitTest(browser, [[100, 8], [500, 8], [860, 8], [1100, 8]]);
    if (hits) expect(hits).toEqual([2, 2, 2, 1]);
    expect(await page.locator('.shell').evaluate(el => el.offsetWidth - el.clientWidth)).toBe(0);
    await page.getByRole('button', { name: 'Profile: head' }).click();
    await expect(page.getByRole('button', { name: 'Change server', exact: true })).toHaveCount(1);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Open Northbound', exact: true }).click();
    await page.locator('.detail-actions').getByRole('button', { name: /^(Play now|Resume .+)$/ }).click();
    await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(.2);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await page.getByRole('button', { name: 'Fullscreen (F)', exact: true }).click();
    await expect.poll(fullscreen).toBe(true); await expect(page.locator('body')).toHaveClass(/fullscreen/);
    await expect(page.locator('.window-zone')).toBeHidden(); await expect(page.locator('.titlebar')).toBeHidden();
    const geometry = await page.locator('.stage').evaluate(el => ({ width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height, viewportWidth: innerWidth, viewportHeight: innerHeight }));
    expect(geometry.width).toBe(geometry.viewportWidth); expect(geometry.height).toBe(geometry.viewportHeight);
    await page.keyboard.press('Escape'); await expect.poll(fullscreen).toBe(false); await expect(page.locator('body')).not.toHaveClass(/fullscreen/);
    await expect(page.locator('video')).toBeVisible();
    await page.keyboard.press('f'); await expect.poll(fullscreen).toBe(true);
    await page.keyboard.press('f'); await expect.poll(fullscreen).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    await browser?.close(); app.downloads.close(); app.closePlayback(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('the receiver window closes even when its page no longer answers', async () => {
  const f = await fixtures(), root = await fs.mkdtemp(path.join(f.dir, 'receiver-stuck-'));
  const { app, server, db } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  let browser;
  try {
    await app.createUser('head', 'receiver-stuck-test', 'admin');
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, MATRO_USER_DATA: path.join(root, 'profile'), MATRO_WEB_URL: `http://127.0.0.1:${server.address().port}` }; delete env.ELECTRON_RUN_AS_NODE;
    browser = await electron.launch({ args: [path.resolve(__dirname, 'web-host.cjs')], env });
    const page = await browser.firstWindow();
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('head');
    await page.getByLabel('Password', { exact: true }).fill('receiver-stuck-test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Profile: head' })).toBeVisible();
    const exited = browser.waitForEvent('close', { timeout: 10000 });
    await page.evaluate(() => { setTimeout(() => { const until = Date.now() + 20000; while (Date.now() < until); }); });
    await browser.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await exited;
  } finally {
    await browser?.close(); app.downloads.close(); app.closePlayback();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});
