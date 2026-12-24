// Tiny DOM helper. Text always goes in as text nodes, never HTML, so names typed by other viewers cannot inject markup.
import { plainNotice } from '../../../packages/core/client/playback-status.js';
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'style') for (const [name, v] of Object.entries(value)) el.style.setProperty(name, v);
    else if (key in el && key !== 'list') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false));
  return el;
}
export const say = message => {
  const toast = document.getElementById('toast');
  toast.textContent = plainNotice(message); toast.hidden = false; clearTimeout(say.timer);
  say.timer = setTimeout(() => { toast.hidden = true; }, 5000);
};
// A dialog in the desktop's own dialog style. Resolves when closed; `close(value)` picks the result.
export function dialog(title, body, { wide = false } = {}) {
  let finish; const done = new Promise(resolve => { finish = resolve; });
  const el = h('dialog', { class: `web-dialog${wide ? ' wide' : ''}`, 'aria-label': title },
    h('div', { class: 'section-heading' }, h('h2', {}, title), h('button', { type: 'button', class: 'icon-button', 'aria-label': 'Close', onclick: () => close(null) }, '×')), body);
  let value = null;
  const close = result => { value = result; el.close(); };
  el.addEventListener('close', () => { el.remove(); finish(value); });
  document.body.append(el); el.showModal();
  return { el, close, done };
}
// A yes/no question in the same dialog; Cancel has focus, so Enter never destroys anything.
export async function ask(title, body, action, cancel = 'Cancel') {
  const box = dialog(title, h('div', {}, h('p', { class: 'muted' }, body), h('div', { class: 'show-actions' },
    h('button', { class: 'pill', type: 'button', autofocus: true, onclick: () => box.close(false) }, cancel),
    h('button', { class: 'pill primary', type: 'button', onclick: () => box.close(true) }, action))));
  return await box.done === true;
}
export function qrTile(code) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), path = document.createElementNS(svg.namespaceURI, 'path');
  svg.setAttribute('viewBox', `-3 -3 ${code.size + 6} ${code.size + 6}`);
  svg.setAttribute('class', 'qr'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'QR code');
  path.setAttribute('d', code.path); svg.append(path);
  return svg;
}
// Linux with a C locale lists a language "c", which Intl rejects and the whole page with it.
export const languageNames = new Intl.DisplayNames([...navigator.languages.filter(tag => tag.length > 1), 'en'], { type: 'language' });
export const LANGUAGES = 'en ja pl de fr es it pt ru uk cs sk hu ro nl sv no da fi el tr he ar zh ko hi th vi id bg hr sr sl lt lv et ca fa'.split(' ');
export function languageName(code) { try { return languageNames.of(code) || code; } catch { return code; } }
export function languageSelect(value) {
  const sorted = [...LANGUAGES].sort((a, b) => languageName(a).localeCompare(languageName(b)));
  return h('select', { name: 'language' }, sorted.map(code => h('option', { value: code, selected: code === value }, languageName(code))), h('option', { value: 'und', selected: value === 'und' }, 'Unknown'));
}
// Copy text to the clipboard. The async Clipboard API only exists on HTTPS and localhost, so on a plain-HTTP address (the
// LAN) fall back to a hidden textarea inside `within` (a modal dialog only lets its own contents take focus).
export async function copyText(text, within = document.body) {
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; } } catch { /* fall through */ }
  const area = h('textarea', { value: text, readOnly: true, 'aria-hidden': 'true', style: { position: 'fixed', top: '0', left: '0', opacity: '0' } });
  within.append(area); area.focus(); area.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch { /* not allowed */ }
  area.remove();
  return ok;
}
export function selectText(el) { const range = document.createRange(); range.selectNodeContents(el); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); }
