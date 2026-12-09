import { confirmDialog } from '../../../packages/browser-ui/library-states.js';

// Touch has no mousemove to wake the player's hidden controls, so a tap on the picture wakes them first and only
// toggles play when they were already showing.
// What counts as a phone: a narrow window, or a touch screen turned sideways (short). Keep in step with web.css.
const phone = matchMedia('(max-width:720px), (pointer:coarse) and (max-height:480px)');
let swallow = false, timer = 0;
// A wake tap that never becomes a click must not swallow the next one.
const forgetWake = () => { swallow = false; clearTimeout(timer); };
document.addEventListener('pointercancel', forgetWake, true);
document.addEventListener('pointerdown', event => {
  if (event.pointerType === 'mouse') { forgetWake(); return; }
  const stage = event.target.closest?.('.stage');
  if (!stage) return;
  // The loading pill and error card stay on screen while the controls are hidden, so their buttons act on the first tap.
  swallow = stage.classList.contains('idle') && !event.target.closest('.stage-message');
  clearTimeout(timer); timer = setTimeout(() => { swallow = false; }, 700);
  stage.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
}, true);
document.addEventListener('click', event => {
  if (!swallow) return;
  swallow = false;
  event.stopPropagation(); event.preventDefault();
}, true);
// On a phone the queue is a sheet over the controls, so a tap on the picture above it closes it.
document.addEventListener('click', event => {
  if (!phone.matches || !document.querySelector('.player-layout.with-queue')) return;
  if (!event.target.closest?.('.stage') || event.target.closest('.queue-panel, .player-controls, .player-top, .tracks-panel, .stage-message')) return;
  event.stopPropagation(); event.preventDefault();
  document.querySelector('[data-action="queue"]')?.click();
}, true);
// Destructive taps on a phone ask first: starting over discards the resume point, un-marking discards "watched".
let confirmed = null;
document.addEventListener('click', event => {
  if (!phone.matches) return;
  const button = event.target.closest?.('[data-restart], [data-complete], [data-action=complete-current]');
  if (!button || button === confirmed) { confirmed = null; return; }
  const restart = button.hasAttribute('data-restart');
  const label = button.getAttribute('aria-label') || button.textContent.trim();
  // An episode's watched toggle keeps one label and says its state with aria-pressed.
  const unmark = button.hasAttribute('data-complete') && button.hasAttribute('aria-pressed') ? button.getAttribute('aria-pressed') === 'true' : /^Mark unwatched\b/i.test(label);
  if (!restart && !unmark) return;
  event.stopPropagation(); event.preventDefault();
  confirmDialog({ title: restart ? 'Start from the beginning?' : 'Mark unwatched?', action: restart ? 'Start over' : 'Mark unwatched' })
    .then(yes => { if (yes && button.isConnected) { confirmed = button; button.click(); } });
}, true);
