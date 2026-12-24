import { confirmDialog } from './library-states.js';
import { removeBody, SAVED_COPY } from '../core/client/offline-copy.js';
import { compareEpisodes, seasonKey } from '../core/client/watch-progress.js';
import { markLabel, saveAllLabel, saveFromLabel, saveLabel, savePace, saveSeasonLabel } from '../core/client/title-text.js';

export function createTitleActions({ api, $, esc, icon, code, completed, menuToggle, toast, canFind, rememberAdded }) {
  const menuItem = (attribute, label, glyph, detail = '') => `<button class="pill" role="menuitem" ${attribute}>${glyph ? icon(glyph) : ''}${detail ? `<span class="save-text">${esc(label)}<small class="save-detail">${esc(detail)}</small></span>` : esc(label)}</button>`;
  const saveButton = (item, cls) => `<button class="${cls}" data-offline-save="${esc(item.id)}" data-episode="${item.kind === 'show'}"${api.offlineSave ? '' : ' disabled hidden'}>${icon('download')}<span>${saveLabel('idle', item.kind === 'show')}</span></button>`;
  const subtitleButton = item => item.kind === 'audio' ? ''
    : canFind() ? `<button class="pill" data-find-subtitles="${esc(item.id)}">Find subtitles</button>`
    : api.loadSubtitle ? `<button class="pill" data-title-subtitle="${esc(item.id)}">Add subtitles</button>` : '';

  function save(items, target) {
    const show = target.kind === 'show', key = seasonKey(target);
    const season = items.filter(item => seasonKey(item) === key), rest = season.filter(item => compareEpisodes(item, target) >= 0);
    const every = items.filter(item => item.kind === 'show');
    const many = (label, list) => menuItem(`data-offline-many="${esc(list.map(item => item.id).join(','))}"`, label, 'download', savePace(list.length));
    const actions = [
      show && api.offlineSaveMany && many(saveSeasonLabel(key), season),
      show && api.offlineSaveMany && rest.length > 1 && many(saveFromLabel(code(target), target.seasonGroup), rest),
      show && api.offlineSaveMany && every.length > season.length && many(saveAllLabel, every),
      show && api.offlineSmartOptions && menuItem(`data-offline-smart="${esc(target.id)}"`, SAVED_COPY.smartTitle, 'download'),
      target.kind === 'movie' && api.canCompareEditions !== false && menuItem(`data-upgrade="${esc(target.id)}"`, 'Find better quality / compare editions', 'search'),
    ].filter(Boolean);
    const main = api.offlineSave || api.offlineState ? saveButton(target, actions.length ? 'pill split-main' : 'pill') : '';
    if (!actions.length) return main;
    if (!main) return `<button class="pill" data-upgrade="${esc(target.id)}">${icon('search')}Find better quality / compare editions</button>`;
    return `<span class="menu split" role="group" aria-label="Save offline">${main}${menuToggle('pill', 'More save options', icon('chevron'))}<span class="menu-items" role="menu">${actions.join('')}</span></span>`;
  }

  // A quiet text action beside the pills: marking a film watched is rare next to playing it.
  const mark = target => `<button class="text-button mark-watched" data-complete="${esc(target.id)}">${markLabel(completed(target.id))}</button>`;

  function paint(scope = $('#detail-overlay')) {
    if (!scope?.isConnected || !api.offlineState) return;
    for (const button of scope.querySelectorAll('[data-offline-save]')) {
      const state = api.offlineState(button.dataset.offlineSave) || 'idle';
      const label = saveLabel(state, button.dataset.episode === 'true');
      button.disabled = state !== 'idle' || !api.offlineSave;
      button.hidden = state === 'idle' && !api.offlineSave;
      button.innerHTML = icon(state === 'saved' ? 'check' : 'download') + `<span>${label}</span>`;
    }
    const remove = scope.querySelector('[data-offline-remove]');
    if (remove) remove.hidden = !remove.dataset.offlineRemove.split(',').some(id => api.offlineState(id) === 'saved');
  }

  async function remove(ids, name) {
    if (!await confirmDialog({ title: SAVED_COPY.removeTitle, body: removeBody(name), action: SAVED_COPY.remove })) return;
    await api.offlineRemove(ids.split(','));
    await paint();
  }

  async function addSubtitle(id) {
    const result = await api.loadSubtitle(id);
    if (!result) return;
    const remembered = rememberAdded(id, result.track);
    toast(result.warning || remembered || 'Added. Pick it in the player’s subtitle list.');
  }

  return { save, mark, subtitleButton, paint, remove, addSubtitle };
}
