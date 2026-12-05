// Account settings, Mnemo: link this Matro account to a Mnemo account. The code is shown here and approved in Mnemo.
import { api } from './http.js';
import { dialog, h } from './dom.js';
import { failure as failureText } from '../../../packages/core/client/playback-status.js';

const POLL_MS = 2000;
// The server decides this address; the page still opens only a real http(s) one.
export const httpUrl = value => { try { const url = new URL(value); return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null; } catch { return null; } };
const when = iso => iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : null;

// `root.dispose()` retires the panel: nothing it started may publish, draw or poll again, and its requests are aborted.
// Unlinking and cancelling a code are left alone; they are the person's decision and finish on their own.
export function mnemoPanel(user, state) {
  const call = (method, url, signal) => api(method, url, method === 'GET' ? undefined : {}, { accountId: user.id, signal });
  const root = h('div', { class: 'mnemo-panel' });
  let status = state.mnemo, link = null, note = '', busy = false, run = 0, timer = 0, disposed = false;
  let flow = new AbortController(); const life = new AbortController();

  const publish = next => { if (disposed) return; status = next; state.mnemo = next; document.dispatchEvent(new CustomEvent('matro:mnemo', { detail: next })); };
  const stop = () => { run++; clearTimeout(timer); link = null; flow.abort(); flow = new AbortController(); };
  const failure = error => { if (error?.name !== 'AbortError') note = failureText(error, 'Something went wrong.'); };
  root.dispose = () => { disposed = true; stop(); life.abort(); };
  const act = async work => { busy = true; draw(); try { await work(); } catch (error) { failure(error); } busy = false; draw(); };

  async function start(message = '') {
    stop(); note = message;
    const mine = ++run;
    const shown = await call('POST', '/api/mnemo/link', flow.signal);
    if (mine !== run) return;
    link = shown;
    timer = setTimeout(() => tick(mine), POLL_MS);
  }
  async function tick(mine) {
    if (mine !== run || disposed || !root.isConnected) return;
    try {
      const result = await call('POST', '/api/mnemo/link/poll', flow.signal);
      if (mine !== run) return;
      if (result.status === 'linked') { const { status: _done, ...next } = result; stop(); note = ''; publish(next); draw(); return; }
      if (result.status === 'expired') { link = { ...link, expired: true }; draw(); return; }
    } catch (error) {
      if (mine !== run) return;
      // The code was claimed by someone else, or the link is gone: a fresh code is the only way on.
      if (error.code === 'mnemo-claim-lost' || error.status === 409) { await act(() => start('That code was already used. Here is a new one.')); return; }
      if (error.status >= 400 && error.status < 500 && error.status !== 429) { stop(); failure(error); draw(); return; }
    }
    if (mine !== run) return;
    timer = setTimeout(() => tick(mine), POLL_MS);
  }
  async function unlink() {
    const box = dialog('Unlink Mnemo?', h('div', {}, h('p', { class: 'muted' }, 'Matro stops sending what you watch and rate to Mnemo. Nothing is deleted on either side, and you can link again later.'),
      h('div', { class: 'show-actions' }, h('button', { class: 'pill', type: 'button', autofocus: true, onclick: () => box.close(false) }, 'Cancel'),
        h('button', { class: 'pill primary', type: 'button', onclick: () => box.close(true) }, 'Unlink'))));
    if (!await box.done) return;
    await act(async () => {
      const next = await call('DELETE', '/api/mnemo/link');
      publish(next);
      note = next.remoteRevoked === false ? 'Unlinked here. Mnemo could not be reached, so also remove Matro under Linked apps in Mnemo.' : '';
    });
  }
  async function cancel() { stop(); note = ''; draw(); await call('DELETE', '/api/mnemo/link').catch(() => {}); }

  function draw() {
    const kids = [];
    if (!status) kids.push(h('p', { class: 'muted', role: 'status' }, note || 'Checking Mnemo…'));
    else if (status.linked) {
      kids.push(h('p', {}, 'Linked to ', h('strong', {}, status.name || 'your Mnemo account'), '.'),
        h('p', { class: 'muted' }, status.lastSync ? `Last synced ${when(status.lastSync)}.` : 'Not synced yet.'),
        h('div', { class: 'show-actions' }, h('button', { class: 'pill', type: 'button', disabled: busy, onclick: unlink }, 'Unlink')));
    } else if (link && !link.expired) {
      const approve = httpUrl(link.approveUrl);
      kids.push(h('p', { class: 'muted' }, 'Open Mnemo, sign in, and enter this code to approve the link.'),
        h('p', { class: 'web-code mnemo-code mono', 'aria-label': `Link code ${link.code.split('').join(' ')}`, role: 'status' }, link.code),
        h('p', { class: 'dim small' }, `Valid until ${new Date(link.expiresAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}. Waiting for approval…`),
        h('div', { class: 'show-actions' }, approve ? h('a', { class: 'pill primary', href: approve, target: '_blank', rel: 'noopener' }, 'Open Mnemo') : null,
          h('button', { class: 'pill', type: 'button', onclick: cancel }, 'Cancel')));
    } else {
      kids.push(h('p', { class: 'muted' }, link?.expired ? 'That code expired.' : 'Link a Mnemo account to send what you watch to it and see your Mnemo rating on each title. Linking stays with this Matro account.'),
        h('div', { class: 'show-actions' }, h('button', { class: 'pill primary', type: 'button', disabled: busy, onclick: () => act(() => start()) }, link?.expired ? 'Get a new code' : 'Link Mnemo')));
    }
    if (note && status) kids.push(h('p', { class: 'web-error', role: 'alert' }, note));
    root.replaceChildren(...kids);
  }

  draw();
  call('GET', '/api/mnemo', life.signal).then(next => { if (disposed) return; publish(next); draw(); }).catch(error => { if (disposed) return; failure(error); status ||= state.mnemo; draw(); });
  return root;
}
