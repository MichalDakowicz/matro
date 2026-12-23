const { test, expect, chromium } = require('@playwright/test');
const path = require('node:path');

// On Windows, Chromium stops presenting captions in the black bars of a wide film while the player's hidden heading is a
// fully transparent layer (opacity 0). Neither headless Chromium nor page.screenshot() shows that loss, so this guards the
// styles that trigger it: hidden controls keep a trace of opacity or leave the layer tree, and the caption stays in the stage.
test('hiding the player controls leaves no fully transparent layer over the captions', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
    await page.setContent(`<body class="in-player"><div class="player-layout" style="height:940px"><main class="stage"><video></video>
      <div class="subtitle-overlay" style="--caption-x:50%;--caption-y:100%;--caption-top:68px;--caption-bottom:116px"><div class="subtitle-caption"><div><span>Downloaded line</span></div></div></div>
      <div class="player-top"><h1>Wide Film</h1></div><div class="player-controls">Controls</div></main></div></body>`);
    await page.addStyleTag({ path: path.resolve(__dirname, '../packages/browser-ui/styles.css') });
    for (const idle of [false, true]) {
      await page.locator('.stage').evaluate((stage, on) => stage.classList.toggle('idle', on), idle);
      await page.waitForTimeout(300);
      const box = await page.locator('.subtitle-caption').boundingBox();
      expect(box.height).toBeGreaterThan(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(940);
      for (const layer of ['.player-top', '.player-controls']) {
        const { opacity, visibility } = await page.locator(layer).evaluate(el => { const { opacity, visibility } = getComputedStyle(el); return { opacity: Number(opacity), visibility }; });
        if (idle) expect(opacity).toBeLessThan(.02);
        expect(visibility === 'hidden' || opacity > 0, `${layer} is a fully transparent layer`).toBe(true);
      }
    }
  } finally { await browser.close(); }
});
