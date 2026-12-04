// Touch has no mousemove to wake the player's hidden controls, so a tap on the picture wakes them first and only
// toggles play when they were already showing.
// What counts as a phone: a narrow window, or a touch screen turned sideways (short). Keep in step with web.css.
const phone = matchMedia('(max-width:720px), (pointer:coarse) and (max-height:480px)');
let swallow = false, timer = 0, touched = false;
// A double tap on an outer third of the picture seeks, so one tap there waits this long before it plays or pauses.
const DOUBLE_TAP_MS = 260;
let tapped = null, tapTimer = 0;
const press = action => document.querySelector(`.control-row [data-action="${action}"]`)?.click();
const sideOf = event => {
  if (!touched || !event.target.matches?.('.stage video')) return null;
  const { left, width } = event.target.getBoundingClientRect(), at = (event.clientX - left) / width;
  return at < 1 / 3 ? 'backward' : at > 2 / 3 ? 'forward' : null;
};
// A pending tap belongs to the picture it started on: once that player is torn down it does nothing.
const arm = (side, video, toggles) => {
  clearTimeout(tapTimer); tapped = { side, video };
  tapTimer = setTimeout(() => { tapped = null; if (toggles && video.isConnected) press('toggle'); }, DOUBLE_TAP_MS);
};
// A wake tap that never becomes a click must not swallow the next one.
const forgetWake = () => { swallow = false; clearTimeout(timer); };
document.addEventListener('pointercancel', forgetWake, true);
document.addEventListener('pointerdown', event => {
  touched = event.pointerType !== 'mouse';
  if (!touched) { forgetWake(); return; }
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
  // The tap that wakes the controls never plays or pauses, but it can be the first half of a double tap.
  const side = sideOf(event); if (side) arm(side, event.target, false);
}, true);
// On a phone the queue is a sheet over the controls, so a tap on the picture above it closes it.
document.addEventListener('click', event => {
  if (!phone.matches || !document.querySelector('.player-layout.with-queue')) return;
  if (!event.target.closest?.('.stage') || event.target.closest('.queue-panel, .player-controls, .player-top, .tracks-panel, .stage-message')) return;
  event.stopPropagation(); event.preventDefault();
  document.querySelector('[data-action="queue"]')?.click();
}, true);
document.addEventListener('click', event => {
  const side = !event.defaultPrevented && sideOf(event); if (!side) return;
  event.stopPropagation(); event.preventDefault();
  if (tapped?.side !== side || tapped.video !== event.target) { arm(side, event.target, true); return; }
  clearTimeout(tapTimer); tapped = null; press(side);
}, true);
// The browser also reports the pair as a double click, which would toggle fullscreen.
document.addEventListener('dblclick', event => { if (sideOf(event)) { event.stopPropagation(); event.preventDefault(); } }, true);
// Destructive taps on a phone ask first: starting over discards the resume point, un-marking discards "watched".
const askToConfirm = (title, confirm) => new Promise(resolve => {
  const dialog = document.createElement('dialog');
  dialog.className = 'web-dialog confirm-dialog';
  const heading = document.createElement('h2'); heading.textContent = title;
  const actions = document.createElement('div'); actions.className = 'show-actions';
  const yes = document.createElement('button'); yes.className = 'pill primary'; yes.textContent = confirm;
  const no = document.createElement('button'); no.className = 'pill'; no.textContent = 'Cancel';
  yes.addEventListener('click', () => dialog.close('yes')); no.addEventListener('click', () => dialog.close('no'));
  actions.append(yes, no); dialog.append(heading, actions);
  dialog.addEventListener('close', () => { dialog.remove(); resolve(dialog.returnValue === 'yes'); });
  document.body.append(dialog); dialog.showModal();
});
let confirmed = null;
document.addEventListener('click', event => {
  if (!phone.matches) return;
  const button = event.target.closest?.('[data-restart], [data-complete]');
  if (!button || button === confirmed) { confirmed = null; return; }
  const restart = button.hasAttribute('data-restart');
  if (!restart && !/incomplete/i.test(`${button.getAttribute('aria-label') || ''} ${button.textContent}`)) return;
  event.stopPropagation(); event.preventDefault();
  askToConfirm(restart ? 'Start from the beginning?' : 'Mark as not watched?', restart ? 'Start over' : 'Mark not watched').then(yes => { if (yes) { confirmed = button; button.click(); } });
}, true);
