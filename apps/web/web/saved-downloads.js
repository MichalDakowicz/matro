import { ask, h } from './dom.js';
import { resumable } from './offline-store.js';
import { act, button, row, savedRows } from './saved-rows.js';
import { alertControl } from './alerts.js';
import { formatBytes as size } from '../../../packages/core/client/media-text.js';
import { CAP_CHOICES, batchesOf } from '../../../packages/core/client/smart-plan.js';
import { offlineRows } from '../../../packages/core/client/offline-rows.js';
import { SAVED_COPY, SUBTITLE_UPLOAD_COPY, capReached, smartSummary, subtitleUploadsWaiting } from '../../../packages/core/client/offline-copy.js';

const group = (title, children) => children.length ? h('section', {}, h('h3', { class: 'web-sub' }, title), ...children) : null;

// The Downloads tab on a server: what is saved on this device. Returns a function that stops it updating.
export function mountSavedDownloads(node, { offline, matro, state, onOpenTitle }) {
  const body = h('div', { class: 'saved-downloads' });
  node.replaceChildren(h('div', { class: 'page-head' }, h('div', {}, h('h1', { class: 'page-title' }, 'Downloads'), h('p', { class: 'page-sub' }, SAVED_COPY.title))), body);
  let run = 0;
  const { jobRow, recordRow, unavailableRow } = savedRows({ offline, matro, onOpenTitle });
  const cap = h('select', { onchange: act(async () => {
    try { await matro.setOfflineCap(CAP_CHOICES[Number(cap.value)][1]); }
    finally { await draw(); }
  }) }, CAP_CHOICES.map(([label], index) => h('option', { value: index }, label)));
  const meter = h('div'), contents = h('div');
  body.append(...[meter,
    h('section', {}, h('label', { class: 'player-setting' }, SAVED_COPY.capHeading, cap), h('p', { class: 'dim' }, SAVED_COPY.capBody)),
    alertControl(SAVED_COPY.alertsHint), contents].filter(Boolean));
  const batchButton = (label, batch, action, operation, disabled) => {
    const control = button(label, act(operation), disabled);
    control.dataset.batch = batch.id;
    control.dataset.batchAction = action;
    control.setAttribute('aria-label', `${label} for ${batch.label}`);
    return control;
  };
  function drawMeter(usage, estimate) {
    const free = estimate?.quota ? Math.max(0, estimate.quota - (estimate.usage || 0)) : null;
    meter.replaceChildren(h('p', { class: 'dim' }, `${usage.titles} saved · ${size(usage.bytes)} on this device`));
    if (free === null) return;
    meter.append(h('div', { class: 'saved-meter', 'aria-hidden': 'true' }, h('span', { style: { width: `${usage.bytes / (usage.bytes + free || 1) * 100}%` } })),
      h('p', { class: 'dim' }, `${size(free)} free`));
  }
  async function draw() {
    const current = ++run;
    const [records, usage, uploads, settings, estimate] = await Promise.all([offline.store.list(), offline.store.usage(), offline.subtitleUploads(), offline.store.smartSettings(),
      navigator.storage?.estimate?.().catch(() => null)]);
    if (current !== run || !node.isConnected) return;
    cap.value = String(Math.max(0, CAP_CHOICES.findIndex(([, bytes]) => bytes === settings.capBytes)));
    drawMeter(usage, estimate);
    const library = state();
    const batches = batchesOf(records.map(record => ({ ...record, paused: !resumable(record) })), 1);
    const batchRows = batches.map(batch => row(batch.label,
      h('p', { class: 'dim' }, [batch.waiting && `${batch.waiting} saving or waiting`, batch.paused && `${batch.paused} paused`].filter(Boolean).join(' · ')),
      h('div', { class: 'show-actions' },
        batch.waiting ? batchButton(SAVED_COPY.pauseBatch, batch, 'pause', () => offline.changeBatch(batch.id, 'pause')) : null,
        records.some(record => record.batch === batch.id && ['paused', 'failed'].includes(record.state)) ? batchButton(SAVED_COPY.resumeBatch, batch, 'resume', async () => {
          await offline.changeBatch(batch.id, 'resume');
          await matro.refreshOfflineSmart();
        }, !matro.offlineSave) : null,
        batchButton(SAVED_COPY.cancelBatch, batch, 'cancel', async () => {
          if (!await ask(SAVED_COPY.cancelBatchTitle, SAVED_COPY.cancelBatchBody, SAVED_COPY.cancelBatch, SAVED_COPY.keepGoing)) return;
          await offline.changeBatch(batch.id, 'cancel');
          await matro.refreshOfflineSmart();
        }))));
    const rules = Object.entries(settings.rules).map(([key, rule]) => {
      const name = library?.metadata?.[key]?.title || library?.items.find(item => (item.groupId || item.group) === key)?.group || 'Show';
      const stop = button('Stop', act(() => matro.setOfflineRule(key, null)));
      stop.setAttribute('aria-label', `Stop keeping episodes of ${name} ready`);
      return row(name, h('p', { class: 'dim' }, smartSummary(rule)), stop);
    });
    // Only a connected library knows what has left it; offline it lists saved titles alone.
    const catalog = matro.offlineSave && library ? new Set(library.items.map(item => item.id)) : null;
    const gone = catalog ? records.filter(record => !catalog.has(record.id) && !offline.jobs.has(record.id)) : [];
    const goneIds = new Set(gone.map(record => record.id));
    const rows = offlineRows(records.filter(record => !goneIds.has(record.id)), [...offline.jobs.values()], job => job.item.id)
      .map(({ job, record }) => job ? jobRow(job) : recordRow(record));
    const capped = matro.offlineSave ? Math.max(offline.capped, records.filter(record => record.state === 'capped').length) : 0;
    const queued = uploads.filter(upload => !upload.error).length;
    const failed = uploads.filter(upload => upload.error);
    const focused = document.activeElement?.dataset;
    contents.replaceChildren(...[
      capped ? h('p', { role: 'status' }, capReached(capped)) : null,
      group(SAVED_COPY.batches, batchRows),
      group(SAVED_COPY.keptReady, rules),
      ...rows,
      !rows.length && !gone.length ? h('p', { class: 'muted' }, SAVED_COPY.empty) : null,
      queued ? h('p', { role: 'status' }, subtitleUploadsWaiting(queued)) : null,
      ...failed.map(({ body: file, query, error, key }) => row(new URLSearchParams(query).get('filename') || file.name || SUBTITLE_UPLOAD_COPY.fallbackName,
        h('p', { class: 'dim' }, error),
        h('div', { class: 'show-actions' },
          button(SUBTITLE_UPLOAD_COPY.retry, act(() => offline.retrySubtitle(key)), !matro.offlineSave),
          button(SUBTITLE_UPLOAD_COPY.discard, act(() => offline.discardSubtitle(key)))))),
      group(SAVED_COPY.unavailable, gone.map(unavailableRow)),
    ].filter(Boolean));
    if (focused?.batch) {
      const controls = [...contents.querySelectorAll('[data-batch]')].filter(control => control.dataset.batch === focused.batch && !control.disabled);
      (controls.find(control => control.dataset.batchAction === focused.batchAction) || controls[0] || cap).focus({ preventScroll: true });
    }
  }
  const refresh = act(draw), unsubscribe = offline.onChange(refresh);
  refresh();
  return () => { run++; unsubscribe(); };
}
