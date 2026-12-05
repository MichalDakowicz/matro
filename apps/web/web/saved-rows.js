// One row per save in the Saved dialog: what it is doing and the actions that make sense in that state.
import { ask, h, say } from './dom.js';
import { CHUNK, resumable } from './offline-store.js';
import { formatBytes as size } from '../../../packages/core/client/media-text.js';
import { SAVED_COPY, preparingText, removeBody, transferText, waitingText } from '../../../packages/core/client/offline-copy.js';
import { plainNotice } from '../../../packages/core/client/playback-status.js';

export const act = operation => () => { void Promise.resolve().then(operation).catch(error => { if (error.name !== 'AbortError') say(error.message); }); };
export const button = (text, onclick, disabled = false) => h('button', { class: 'pill small', type: 'button', onclick, disabled }, text);
export const row = (title, ...children) => h('section', { class: 'saved-download-row' }, h('strong', {}, title), ...children);
const actions = (...buttons) => h('div', { class: 'show-actions' }, ...buttons);

export function savedRows({ offline, matro, onOpenTitle }) {
  const forget = async (id, options) => { await offline.remove(id, options); await matro.refreshOfflineSmart(); };
  const remove = (id, title) => button(SAVED_COPY.remove, act(async () => {
    if (await ask(SAVED_COPY.removeTitle, removeBody(title), SAVED_COPY.remove)) await forget(id);
  }));
  const cancel = id => button(SAVED_COPY.cancel, act(() => forget(id, { unfinished: true })));
  const disconnected = () => !matro.offlineSave || !navigator.onLine;

  function jobRow(job) {
    const { id, title } = job.item;
    if (!job.active) return row(title, h('p', { class: 'dim' }, waitingText({ queued: true, offline: disconnected() })), actions(cancel(id)));
    const speed = job.size ? (job.have - job.initial) / Math.max(1, (Date.now() - job.started) / 1000) : 0;
    return row(title, h('p', { class: 'dim' }, job.size ? transferText(job.have, job.size, speed) : preparingText(job.prepared)),
      job.size ? h('progress', { value: job.have, max: job.size, 'aria-label': `Saving ${title}` })
        : job.prepared === null ? null : h('progress', { value: job.prepared, max: 1, 'aria-label': `Preparing ${title}` }),
      actions(button('Pause', act(() => offline.cancel(id)))));
  }

  function recordRow(record) {
    const { id, title } = record;
    if (record.complete) return row(title, h('p', { class: 'dim' }, size(record.size)),
      actions(button('Open title', () => onOpenTitle(id)), remove(id, title)));
    const capped = record.state === 'capped', queued = record.state === 'queued' && !record.error;
    const status = waitingText({ queued, offline: disconnected(), capped, error: !!record.error, paused: !resumable(record) });
    const part = record.size ? ` · ${size(Math.min(record.have * CHUNK, record.size))} of ${size(record.size)}` : '';
    return row(title, h('p', { class: 'dim' }, status + part),
      record.error && !capped ? h('p', { class: 'dim' }, plainNotice(record.error)) : null,
      queued ? actions(cancel(id)) : actions(button('Resume', act(() => matro.offlineSave(id)), !matro.offlineSave || capped), remove(id, title)));
  }

  const unavailableRow = record => row(record.title, record.size ? h('p', { class: 'dim' }, `${size(record.size)}`) : null,
    actions(remove(record.id, record.title)));

  return { jobRow, recordRow, unavailableRow };
}
