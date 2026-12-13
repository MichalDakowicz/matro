// Frameless window controls. They stay hidden; pushing the pointer into the top-right corner fills a thin meter,
// then the strip pops out. Focus reveals it too. The hot zones are the only no-drag bits of the drag band.
const icon = shape => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shape}</svg>`;
export const windowStripMarkup = `<div class="edge-meter" aria-hidden="true"></div><div class="corner-hot" aria-hidden="true"></div><div class="corner-hot side" aria-hidden="true"></div><div class="win-strip" role="group" aria-label="Window"><button data-window="minimize" aria-label="Minimize">${icon('<path d="M6.5 12h11"/>')}</button><button data-window="maximize" aria-label="Maximize">${icon('<rect x="6.5" y="6.5" width="11" height="11" rx="2.5"/>')}</button><button data-window="close" aria-label="Close">${icon('<path d="m7.5 7.5 9 9M16.5 7.5l-9 9"/>')}</button></div>`;
const FILL_MS = 700, MARGIN = 24, HIDE_MS = 250;
export function wireWindowStrip() {
  const strip = document.querySelector('.win-strip'), meter = document.querySelector('.edge-meter'), hot = document.querySelectorAll('.corner-hot');
  if (!strip || !meter || strip.dataset.wired) return;
  strip.dataset.wired = '1';
  let edge = null, hideTimer = 0;
  const away = () => document.body.classList.contains('fullscreen');
  const reduced = () => document.body.classList.contains('reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const reset = () => { edge = null; meter.classList.remove('on'); meter.style.transform = 'scaleX(0)'; };
  const show = () => { clearTimeout(hideTimer); strip.classList.add('show'); reset(); };
  const hide = () => { clearTimeout(hideTimer); strip.classList.remove('show'); if (strip.contains(document.activeElement)) document.activeElement.blur(); };
  const loop = () => {
    if (!edge) return;
    if (away()) return reset();
    const fill = (performance.now() - edge.start) / FILL_MS + edge.push / 160;
    meter.style.transform = `scaleX(${Math.min(fill, 1)})`;
    if (fill >= 1) return show();
    requestAnimationFrame(loop);
  };
  hot.forEach(zone => {
    zone.addEventListener('pointermove', event => {
      if (strip.classList.contains('show') || away()) return;
      if (reduced()) return show();
      if (!edge) { edge = { start: performance.now(), push: 0 }; meter.classList.add('on'); requestAnimationFrame(loop); }
      edge.push += Math.max(0, -event.movementY) + Math.max(0, event.movementX);
    });
    zone.addEventListener('pointerleave', event => { if (!event.relatedTarget?.closest?.('.corner-hot')) reset(); });
  });
  let lastMove = null;
  document.addEventListener('pointermove', event => {
    lastMove = event;
    if (!strip.classList.contains('show') || strip.matches(':focus-within')) return;
    const box = strip.getBoundingClientRect();
    clearTimeout(hideTimer);
    if (event.clientY > box.bottom + MARGIN || event.clientX < box.left - MARGIN) hideTimer = setTimeout(hide, HIDE_MS);
  });
  // Shoving past the corner leaves the page, into the resize border of a restored window or off a screen edge: the strongest push there is.
  // The pointer must have been heading there, so moving the window or leaving it elsewhere never pops the strip.
  const nearCorner = event => event && event.clientX >= innerWidth - 320 && event.clientY < 80;
  const pastCorner = event => nearCorner(lastMove) && nearCorner(event) && (event.clientY < 12 || event.clientX >= innerWidth - 12);
  document.documentElement.addEventListener('pointerleave', event => {
    if (pastCorner(event) && !away()) return show();
    reset();
    if (strip.classList.contains('show') && !strip.matches(':focus-within')) { clearTimeout(hideTimer); hideTimer = setTimeout(hide, HIDE_MS); }
  });
  // Delegated here so the buttons work on the receiver sign-in screen, before app.js loads; stopping the event keeps app.js from firing it twice.
  strip.addEventListener('click', event => {
    const button = event.target.closest('[data-window]'); if (!button) return;
    event.stopPropagation(); button.blur(); void (window.matroDesktop || window.matro).window(button.dataset.window);
  });
  strip.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); hide(); } });
}
