// A–Z jump beside a long grid sorted by title: click or drag the rail, arrow through it, or just type a letter.
// The rail fades in once the page scrolls and out again 1.5 s after it stops, unless it is hovered, focused or dragged.
import { letterStarts } from '../core/client/library-browse.js';

const MINIMUM = 30;
const IDLE = 1500, MAX = 1.9, REACH = 3; // the letter under the pointer grows to MAX and the pull fades out over REACH letters
let starts = [], idle = 0, wired = null; // `wired` aborts the previous render's listeners
const cards = () => document.querySelectorAll('.page > .grid > *');

/** `names` are the grid entries' titles in grid order. */
export function letterRail(names) {
  starts = names.length >= MINIMUM ? letterStarts(names) : [];
  if (!starts.length) return '';
  return `<nav class="letter-rail" aria-label="Jump to a letter">${starts.map(({ letter }, at) => `<button type="button" data-letter="${letter}" tabindex="${at ? -1 : 0}" aria-label="Jump to ${letter}">${letter}</button>`).join('')}</nav>`;
}

function jump(letter, focus) {
  const card = cards()[starts.find(entry => entry.letter === letter)?.index];
  if (!card) return false;
  card.scrollIntoView({ block: 'start' });
  if (focus) card.focus({ preventScroll: true, focusVisible: true });
  return true;
}

export function wireLetterRail(page) {
  wired?.abort(); clearTimeout(idle);
  const rail = page.querySelector('.letter-rail');
  if (!rail) return;
  wired = new AbortController();
  const { signal } = wired, buttons = [...rail.children], shell = page.closest('.shell') || page.parentElement;
  let ready = false, dragging = false;
  const hide = () => { clearTimeout(idle); idle = setTimeout(() => { if (dragging || rail.matches(':hover, :focus-within')) return hide(); rail.classList.remove('shown'); }, IDLE); };
  const show = () => { rail.classList.add('shown'); hide(); };
  // A render restores the scroll position, and that scroll event arrives before the next frame's callbacks: skip it so the rail does not flash on every refresh.
  requestAnimationFrame(() => { ready = true; });
  const rearm = () => { if (rail.classList.contains('shown')) hide(); }, end = () => { dragging = false; rearm(); };
  shell.addEventListener('scroll', () => { if (ready) show(); }, { passive: true, signal });
  rail.addEventListener('pointerleave', rearm, { signal });
  rail.addEventListener('focusout', rearm, { signal });
  rail.addEventListener('pointerdown', () => { dragging = true; }, { signal });
  addEventListener('pointerup', end, { signal });
  addEventListener('pointercancel', end, { signal });
  // The letter nearest the pointer swells most and its neighbours follow by distance, as if the edge were pulled out like a line.
  let aim = null, frame = 0;
  const paint = () => {
    frame = 0;
    const calm = document.body.classList.contains('reduce-motion'), near = aim === null ? -1 : Math.round(aim);
    buttons.forEach((button, at) => {
      const d = aim === null ? REACH : Math.abs(at - aim), scale = d >= REACH || calm ? 1 : 1 + (MAX - 1) * (1 + Math.cos(Math.PI * d / REACH)) / 2;
      button.style.setProperty('--s', scale.toFixed(3)); button.classList.toggle('near', at === near);
    });
  };
  const pull = at => { aim = at; frame ||= requestAnimationFrame(paint); };
  // Layout offsets, not the scaled boxes, so the swelling never moves what the pointer is aiming at.
  const slotAt = y => { const step = buttons[0].offsetHeight || 1; return Math.max(0, Math.min(buttons.length - 1, (y - rail.getBoundingClientRect().top - buttons[0].offsetTop - step / 2) / step)); };
  signal.addEventListener('abort', () => cancelAnimationFrame(frame));
  const rove = button => buttons.forEach(other => { other.tabIndex = other === button ? 0 : -1; });
  // A click from the keyboard (detail 0) moves focus to the title as well; a pointer click leaves it.
  rail.addEventListener('click', event => { const button = event.target.closest('button'); if (button) { rove(button); jump(button.dataset.letter, !event.detail); } }, { signal });
  rail.addEventListener('pointermove', event => {
    const at = slotAt(event.clientY);
    pull(at);
    if (!(event.buttons & 1)) return; // dragging only; capture would retarget the click away from the letter
    const button = buttons[Math.round(at)];
    rove(button); jump(button.dataset.letter);
  });
  rail.addEventListener('pointerleave', () => pull(rail.contains(document.activeElement) && document.activeElement.matches('button') ? buttons.indexOf(document.activeElement) : null));
  rail.addEventListener('focusin', event => { const at = buttons.indexOf(event.target); if (at >= 0) pull(at); });
  rail.addEventListener('focusout', () => { if (!rail.matches(':hover')) pull(null); });
  rail.addEventListener('keydown', event => {
    const at = buttons.indexOf(event.target), to = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: buttons.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const next = buttons[Math.max(0, Math.min(buttons.length - 1, to))];
    rove(next); next.focus();
  });
}

document.addEventListener('keydown', event => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented || !/^[a-z#]$/i.test(event.key)) return;
  if (!document.querySelector('.letter-rail') || document.querySelector('dialog[open], #detail-overlay, .web-layer') || event.target.closest?.('input, textarea, select')) return;
  if (jump(event.key.toUpperCase(), true)) event.preventDefault();
});
