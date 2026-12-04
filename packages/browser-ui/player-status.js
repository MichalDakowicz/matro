// What sits over the picture while a file loads or fails: a glass pill with the elapsed wait and Cancel, or an error
// card with Try again and Back. showMessage() runs on every media event, so an unchanged state is left alone.
import { playbackError, preparingLabel } from '../core/client/playback-status.js';

export function createPlayerStatus({ esc, fmt }) {
  let timer = null;
  function wait(element) {
    if (element.querySelector('.stage-loading')) return;
    // The server reports no prepare progress, so elapsed time is what shows the wait is alive.
    const [label, clock] = preparingLabel(fmt(0)).split(' · ');
    element.innerHTML = `<div class="stage-loading"><span role="status">${label}</span><span class="stage-clock" aria-hidden="true">· ${clock}</span><button class="pill" data-action="library" aria-label="Cancel and go back">Cancel</button></div>`;
    const node = element.querySelector('.stage-clock'), started = Date.now();
    clearInterval(timer);
    timer = setInterval(() => {
      if (!node.isConnected) { clearInterval(timer); return; }
      node.textContent = `· ${fmt((Date.now() - started) / 1000)}`;
    }, 1000);
  }
  function fail(element, error) {
    if (element.querySelector('.stage-card')?.dataset.error === error) return;
    const { text, details } = playbackError(error);
    element.innerHTML = `<div class="stage-card" role="alert"><h2>Couldn’t play this file.</h2><p>${esc(text)}</p>${details ? `<button class="text-button" type="button" aria-expanded="false">Show details</button><p class="stage-details mono" hidden>${esc(details)}</p>` : ''}<button class="pill primary" data-action="retry">Try again</button><button class="text-button" data-action="library" aria-label="Back to library">Back</button></div>`;
    element.querySelector('.stage-card').dataset.error = error;
    const toggle = element.querySelector('[aria-expanded]');
    toggle?.addEventListener('click', () => {
      const open = toggle.getAttribute('aria-expanded') !== 'true';
      toggle.setAttribute('aria-expanded', String(open)); toggle.textContent = open ? 'Hide details' : 'Show details';
      element.querySelector('.stage-details').hidden = !open;
    });
  }
  // `idle` is the markup for neither state (the audio cover, or nothing).
  const show = (element, { error, loading, idle = '' }) => {
    element.classList.toggle('error', !!error);
    if (error || !loading) clearInterval(timer);
    if (error) fail(element, error);
    else if (loading) wait(element);
    else element.innerHTML = idle;
  };
  show.stop = () => clearInterval(timer);
  return show;
}
