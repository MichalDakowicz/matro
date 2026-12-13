// The receiver uses the same floating chrome as local Matro. Ordinary browsers
// have no host bridge and keep their normal browser window/fullscreen behavior.
import { windowStripMarkup, wireWindowStrip } from '../../../packages/browser-ui/window-strip.js';
export function installDesktopChrome() {
  const host = window.matroDesktop; if (!host) return;
  document.body.classList.add('desktop-receiver');
  const header = document.createElement('header'); header.className = 'titlebar';
  const zone = document.querySelector('.window-zone'); if (!zone) return;
  const source = document.createElement('button'); source.className = 'pill desktop-source-button'; source.textContent = 'Server'; source.setAttribute('aria-label', 'Change server');
  source.addEventListener('click', () => { void host.chooseSource(); }); zone.querySelector('.brand')?.before(source);
  // After #app, as in local mode: Electron applies drag regions in document order (see styles.css).
  document.body.append(header); document.body.insertAdjacentHTML('beforeend', windowStripMarkup); wireWindowStrip();
}
