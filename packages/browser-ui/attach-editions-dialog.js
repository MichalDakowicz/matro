// Rename and move files from a show's non-season subfolder ("DC", "Director's Cut") so they attach to their standard episodes as editions.
import { defaultEditionLabel, editionFilename, fileBase, sanitizeEditionLabel, suggestSeasonAttachments } from '../core/client/season-editions.js';
import { enhanceIn } from './select.js';

const parentFolder = file => {
  const parts = String(file || '').split(/[\\/]/).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 2] : '';
};

export function askAttachEditions({ seasonGroup, sources, targets, episodeLabel, esc, failure, submit }) {
  const existing = document.getElementById('attach-editions-dialog');
  if (existing?.open) return Promise.resolve(null);
  existing?.remove();
  const trigger = document.activeElement;
  const targetById = new Map(targets.map(item => [item.id, item]));
  const suggestions = suggestSeasonAttachments(sources, targets, seasonGroup);
  const dialog = document.createElement('dialog');
  dialog.id = 'attach-editions-dialog';
  dialog.className = 'match-dialog attach-dialog';
  dialog.setAttribute('aria-labelledby', 'attach-editions-title');
  const optionsHtml = selectedId => `<option value="">Skip (keep separate)</option>${targets.map(t => `<option value="${esc(t.id)}"${t.id === selectedId ? ' selected' : ''}>${esc(episodeLabel(t))}</option>`).join('')}`;
  dialog.innerHTML = `<div class="section-heading"><h2 id="attach-editions-title">Attach ${esc(seasonGroup)} as editions</h2><button type="button" class="icon-button" data-attach-close aria-label="Close">×</button></div>
    <p class="match-note">Rename and move these files next to their standard episodes so they show up as playable edition options. Watch progress and subtitles stay attached.</p>
    <form class="attach-form">
      <label class="attach-label-field"><span>Edition label</span><input type="text" name="label" maxlength="60" required autocomplete="off" value="${esc(defaultEditionLabel(seasonGroup))}" placeholder="e.g. Director's Cut"></label>
      <div class="attach-list">${sources.map((source, index) => {
        const picked = suggestions.get(source.id) || '';
        const name = fileBase(source.path || source.title);
        return `<div class="attach-row" data-attach-row="${index}">
          <div class="attach-row-top">
            <strong class="attach-source" title="${esc(name)}">${esc(name)}</strong>
            <select class="attach-select" data-source-id="${esc(source.id)}" aria-label="Target episode for ${esc(name)}">${optionsHtml(picked)}</select>
          </div>
          <small class="attach-preview mono" data-attach-preview="${index}"></small>
        </div>`;
      }).join('')}</div>
      <p class="attach-status" role="alert"></p>
      <div class="match-footer attach-footer">
        <span class="attach-summary"></span>
        <div class="attach-actions">
          <button type="button" class="pill small" data-attach-close>Cancel</button>
          <button type="submit" class="pill small primary" data-attach-submit>Rename &amp; attach</button>
        </div>
      </div>
    </form>`;

  document.body.append(dialog);
  enhanceIn(dialog);

  const form = dialog.querySelector('.attach-form');
  const labelInput = form.querySelector('input[name="label"]');
  const selects = [...form.querySelectorAll('select.attach-select')];
  const previews = [...form.querySelectorAll('[data-attach-preview]')];
  const summary = form.querySelector('.attach-summary');
  const status = form.querySelector('.attach-status');
  const submitBtn = form.querySelector('[data-attach-submit]');
  const closeBtns = [...dialog.querySelectorAll('[data-attach-close]')];
  let busy = false;

  function collect() {
    const label = sanitizeEditionLabel(labelInput.value);
    const attachments = [];
    const targetCounts = new Map();
    for (let i = 0; i < selects.length; i++) {
      const targetId = selects[i].value;
      if (!targetId) continue;
      attachments.push({ sourceId: selects[i].dataset.sourceId, targetId, index: i });
      targetCounts.set(targetId, (targetCounts.get(targetId) || 0) + 1);
    }
    return { label, attachments, targetCounts };
  }

  function refresh() {
    const { label, attachments, targetCounts } = collect();
    let hasDuplicate = false;
    for (let i = 0; i < sources.length; i++) {
      const targetId = selects[i].value;
      const preview = previews[i];
      if (!targetId) {
        preview.textContent = `Kept in ${seasonGroup}`;
        preview.classList.remove('attach-warn');
        continue;
      }
      if ((targetCounts.get(targetId) || 0) > 1) {
        hasDuplicate = true;
        preview.textContent = 'Duplicate target episode — choose a different episode or Skip.';
        preview.classList.add('attach-warn');
        continue;
      }
      preview.classList.remove('attach-warn');
      if (!label) {
        preview.textContent = 'Enter an edition label above.';
        continue;
      }
      const target = targetById.get(targetId);
      const destName = editionFilename(target.path || target.title, sources[i].path || sources[i].title, label);
      const folder = parentFolder(target.path);
      preview.textContent = `→ ${folder ? `${folder}/` : ''}${destName}`;
    }
    const count = attachments.length;
    summary.textContent = count ? `${count} of ${sources.length} ${count === 1 ? 'file' : 'files'} will be attached` : 'Choose at least one episode to attach';
    submitBtn.disabled = busy || !label || !count || hasDuplicate;
  }

  labelInput.addEventListener('input', () => { status.textContent = ''; refresh(); });
  for (const select of selects) select.addEventListener('change', () => { status.textContent = ''; refresh(); });
  refresh();

  return new Promise(resolve => {
    let outcome = null;
    const finish = value => { outcome = value; dialog.close(); };
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (!document.querySelector('dialog[open]') && trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
      resolve(outcome);
    }, { once: true });
    dialog.addEventListener('click', event => {
      if (busy) return;
      if (event.target.closest('[data-attach-close]') || event.target === dialog) finish(null);
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy) return;
      const { label, attachments, targetCounts } = collect();
      if (!label || !attachments.length || [...targetCounts.values()].some(n => n > 1)) return;
      busy = true;
      status.textContent = '';
      submitBtn.disabled = true;
      submitBtn.textContent = 'Renaming…';
      labelInput.disabled = true;
      for (const btn of closeBtns) btn.disabled = true;
      for (const select of selects) select.disabled = true;
      try {
        const result = await submit({ label, attachments: attachments.map(({ sourceId, targetId }) => ({ sourceId, targetId })) });
        busy = false;
        finish({ result, label, count: attachments.length, firstTargetId: attachments[0].targetId });
      } catch (error) {
        busy = false;
        status.textContent = failure ? failure(error) : (error?.message || 'Could not attach editions.');
        submitBtn.textContent = 'Rename & attach';
        labelInput.disabled = false;
        for (const btn of closeBtns) btn.disabled = false;
        for (const select of selects) select.disabled = false;
        refresh();
      }
    });
    dialog.showModal();
    labelInput.focus();
    labelInput.select();
  });
}
