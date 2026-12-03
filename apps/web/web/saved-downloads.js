import { h, dialog, say } from './dom.js';
import { CHUNK, resumable } from './offline-store.js';
import { transferRate } from '../../../packages/core/client/download-text.js';
import { formatBytes as size } from '../../../packages/core/client/media-text.js';
import { CAP_CHOICES, batchesOf } from '../../../packages/core/client/smart-plan.js';
import { offlineRows } from '../../../packages/core/client/offline-rows.js';

const button = (text, onclick, disabled = false) => h('button', { class: 'pill small', type: 'button', onclick, disabled }, text);
export function savedDownloads({ offline, matro, state, onOpenTitle }) {
  const body = h('div', { class: 'saved-downloads' });
  const box = dialog('Saved for offline', body, { wide: true });
  let run = 0;
  const act = operation => () => { void Promise.resolve().then(operation).catch(error => { if (error.name !== 'AbortError') say(error.message); }); };
  const cap = h('select', { onchange: act(async () => {
    try { await matro.setOfflineCap(CAP_CHOICES[Number(cap.value)][1]); }
    finally { await draw(); }
  }) }, CAP_CHOICES.map(([label], index) => h('option', { value: index }, label)));
  const capRow = h('section', {}, h('label', { class: 'player-setting' }, 'Storage cap', cap),
    h('p', { class: 'dim' }, 'Applies to automatic episode saves.'));
  const contents = h('div');
  body.append(capRow, contents);
  const batchButton = (label, batch, action, operation, disabled) => {
    const control = button(label, act(operation), disabled);
    control.dataset.batch = batch.id;
    control.dataset.batchAction = action;
    control.setAttribute('aria-label', `${label} for ${batch.label}`);
    return control;
  };
  async function draw() {
    const current = ++run;
    const [records, usage, uploads, settings] = await Promise.all([offline.store.list(), offline.store.usage(), offline.subtitleUploads(), offline.store.smartSettings()]);
    if (current !== run || !box.el.open) return;
    cap.value = String(Math.max(0, CAP_CHOICES.findIndex(([, bytes]) => bytes === settings.capBytes)));
    const batches = batchesOf(records.map(record => ({ ...record, paused: !resumable(record) })), 1);
    const batchRows = batches.map(batch => h('section', { class: 'saved-download-row' }, h('strong', {}, batch.label),
      h('p', { class: 'dim' }, [batch.waiting && `${batch.waiting} saving or waiting`, batch.paused && `${batch.paused} paused`].filter(Boolean).join(' · ')),
      h('div', { class: 'show-actions' },
        batch.waiting ? batchButton('Pause batch', batch, 'pause', () => offline.changeBatch(batch.id, 'pause')) : null,
        records.some(record => record.batch === batch.id && ['paused', 'failed'].includes(record.state)) ? batchButton('Resume batch', batch, 'resume', async () => {
          await offline.changeBatch(batch.id, 'resume');
          await matro.refreshOfflineSmart();
        }, !matro.offlineSave) : null,
        batchButton('Cancel batch', batch, 'cancel', async () => {
          if (!confirm('Cancel this batch? Titles already saved will stay on this device.')) return;
          await offline.changeBatch(batch.id, 'cancel');
          await matro.refreshOfflineSmart();
        }))));
    const library = state();
    const rules = Object.entries(settings.rules).map(([key, rule]) => {
      const name = library?.metadata?.[key]?.title || library?.items.find(item => (item.groupId || item.group) === key)?.group || 'Show';
      const stop = button('Stop', act(() => matro.setOfflineRule(key, null)));
      stop.setAttribute('aria-label', `Stop keeping episodes of ${name} ready`);
      return h('section', { class: 'saved-download-row' }, h('strong', {}, name),
        h('p', { class: 'dim' }, `Keep next ${rule.keep} unwatched${rule.removeWatched ? ' · Removes watched episodes' : ''}`), stop);
    });
    const jobRow = job => {
      const speed = (job.have - job.initial) / Math.max(1, (Date.now() - job.started) / 1000);
      const rate = transferRate(speed);
      const elapsed = rate ? ` · ${rate} · ${Math.ceil((job.size - job.have) / speed)} s left` : '';
      return h('section', { class: 'saved-download-row' }, h('strong', {}, job.item.title),
        h('p', { class: 'dim' }, job.size ? `${size(job.have)} of ${size(job.size)}${elapsed}`
          : !job.active ? 'Queued' : job.prepared === null ? 'Preparing on the server…' : `Preparing on the server · ${Math.round(job.prepared * 100)}%`),
        job.size ? h('progress', { value: job.have, max: job.size, 'aria-label': `Saving ${job.item.title}` })
          : job.prepared === null ? null : h('progress', { value: job.prepared, max: 1, 'aria-label': `Preparing ${job.item.title}` }),
        button('Pause', act(() => offline.cancel(job.item.id))));
    };
    const recordRow = record => h('section', { class: 'saved-download-row' }, h('strong', {}, record.title),
        h('p', { class: 'dim' }, record.complete ? size(record.size) : record.error
          || (record.state === 'capped' ? 'Waiting for space under the storage cap'
            : resumable(record) ? 'Waiting to resume' : record.size ? `${size(Math.min(record.have * CHUNK, record.size))} of ${size(record.size)} · Paused` : 'Paused')),
        h('div', { class: 'show-actions' },
          record.complete ? button('Open title', () => { box.close(); onOpenTitle(record.id); })
            : button('Resume', act(() => matro.offlineSave(record.id)), !matro.offlineSave || record.state === 'capped'),
          button('Remove', act(async () => { await offline.remove(record.id); await matro.refreshOfflineSmart(); }))));
    const rows = offlineRows(records, [...offline.jobs.values()], job => job.item.id)
      .map(({ job, record }) => job ? jobRow(job) : recordRow(record));
    const queued = uploads.filter(upload => !upload.error).length;
    const failed = uploads.filter(upload => upload.error);
    const focused = document.activeElement?.dataset;
    contents.replaceChildren(
      h('p', { class: 'dim' }, `${usage.titles} saved · ${size(usage.bytes)} on this device`),
      ...(offline.capped || records.some(record => record.state === 'capped') ? [h('p', { role: 'status' }, 'Storage cap reached. Free space or raise the cap to save more episodes.')] : []),
      ...rules,
      ...batchRows,
      ...(queued ? [h('p', { role: 'status' }, `${queued} subtitle ${queued === 1 ? 'upload' : 'uploads'} waiting for a connection`)] : []),
      ...(rows.length ? rows : [h('p', { class: 'muted' }, 'Choose Save offline on a movie or episode to watch it here without a connection.')]),
      ...failed.map(({ body: file, query, error, key }) => h('section', { class: 'saved-download-row' },
        h('strong', {}, new URLSearchParams(query).get('filename') || file.name || 'Subtitle upload'),
        h('p', { class: 'dim' }, error),
        h('div', { class: 'show-actions' },
          button('Retry upload', act(() => offline.retrySubtitle(key)), !matro.offlineSave),
          button('Discard upload', act(() => offline.discardSubtitle(key)))))));
    if (focused?.batch) {
      const controls = [...contents.querySelectorAll('[data-batch]')].filter(control => control.dataset.batch === focused.batch && !control.disabled);
      (controls.find(control => control.dataset.batchAction === focused.batchAction) || controls[0] || cap).focus({ preventScroll: true });
    }
  }
  const refresh = act(draw), unsubscribe = offline.onChange(refresh);
  void box.done.then(unsubscribe);
  refresh();
}
