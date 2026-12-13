const { execFileSync } = require('node:child_process');

// Electron applies drag and no-drag boxes in document order, ignoring z-index, clipping and scroll, so the computed
// -webkit-app-region under a point proves nothing. This models it: any no-drag box placed after the band that overlaps it
// cuts it away, so each one must be window chrome.
function dragBandHoles(page) {
  return page.evaluate(() => {
    const band = document.querySelector('.titlebar'), { bottom } = band.getBoundingClientRect();
    return [...document.querySelectorAll('body *')].filter(el => {
      if (!(band.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) || el.closest('.corner-hot, .win-strip')) return false;
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.top < bottom && box.bottom > 0 && getComputedStyle(el).getPropertyValue('-webkit-app-region') === 'no-drag';
    }).map(el => `${el.tagName.toLowerCase()}.${el.className}`);
  });
}

// What Windows itself makes of each window point (WM_NCHITTEST): 2 drags the window, 1 reaches the page, 12 to 14 resize.
// Null off Windows.
async function hitTest(app, points) {
  if (process.platform !== 'win32') return null;
  const { hwnd, x, y, scale } = await app.evaluate(({ BrowserWindow, screen }) => {
    const win = BrowserWindow.getAllWindows()[0], { x, y } = win.getContentBounds();
    return { hwnd: win.getNativeWindowHandle().readBigUInt64LE().toString(), x, y, scale: screen.getDisplayMatching(win.getBounds()).scaleFactor };
  });
  const script = `Add-Type 'using System; using System.Runtime.InteropServices; public static class W { [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l); }'
foreach ($p in $env:HIT_POINTS.Split(';')) { $x, $y = $p.Split(','); [W]::SendMessage([IntPtr][Int64]$env:HIT_HWND, 0x84, [IntPtr]::Zero, [IntPtr](([int]$y -shl 16) -bor ([int]$x -band 0xFFFF))).ToInt32() }`;
  const HIT_POINTS = points.map(([px, py]) => `${Math.round((x + px) * scale)},${Math.round((y + py) * scale)}`).join(';');
  const out = execFileSync('powershell', ['-NoProfile', '-Command', script], { env: { ...process.env, HIT_HWND: hwnd, HIT_POINTS } }).toString();
  return out.trim().split(/\s+/).map(Number);
}

module.exports = { dragBandHoles, hitTest };
