import { compareEpisodes, sameRun, seasonKey, seasonKeys, seasonLabel } from '../core/client/watch-progress.js';
import { markLabel, markSeasonLabel, markShowLabel, saveFromLabel, saveLabel, savePace, saveSeasonLabel } from '../core/client/title-text.js';

export function createTitleActions({ api, $, esc, icon, code, episodeName, completed, menu, menuToggle, toast }) {
  const menuItem = (attribute, label, detail = '') => `<button class="text-button" role="menuitem" ${attribute}><span>${esc(label)}${detail ? `<small>${esc(detail)}</small>` : ''}</span></button>`;
  const saveButton = (item, cls, role = '') => `<button class="${cls}" ${role} data-offline-save="${esc(item.id)}" data-episode="${item.kind === 'show'}"${api.offlineSave ? '' : ' disabled hidden'}>${icon('download')}<span>${saveLabel('idle', item.kind === 'show')}</span></button>`;
  const subtitleButton = (item, inMenu = false) => !api.loadSubtitle || item.kind === 'audio' ? '' : inMenu
    ? menuItem(`data-title-subtitle="${esc(item.id)}"`, 'Add subtitles')
    : `<button class="pill" data-title-subtitle="${esc(item.id)}">Add subtitles</button>`;

  function save(items, target) {
    const show = target.kind === 'show', key = seasonKey(target);
    const season = items.filter(item => seasonKey(item) === key), rest = season.filter(item => compareEpisodes(item, target) >= 0);
    const many = (label, list) => menuItem(`data-offline-many="${esc(list.map(item => item.id).join(','))}"`, label, savePace(list.length));
    const actions = [
      show && api.offlineSaveMany && many(saveSeasonLabel(key), season),
      show && api.offlineSaveMany && rest.length > 1 && many(saveFromLabel(code(target), target.seasonGroup), rest),
      show && api.offlineSmartOptions && menuItem(`data-offline-smart="${esc(target.id)}"`, 'Smart saves'),
      target.kind === 'movie' && api.canCompareEditions !== false && menuItem(`data-upgrade="${esc(target.id)}"`, 'Find better quality / compare editions'),
    ].filter(Boolean);
    const main = api.offlineSave || api.offlineStatus ? saveButton(target, actions.length ? 'pill split-main' : 'pill') : '';
    if (!actions.length) return main;
    if (!main) return `<button class="pill" data-upgrade="${esc(target.id)}">${icon('search')}Find better quality / compare editions</button>`;
    return `<span class="menu split" role="group" aria-label="Save offline">${main}${menuToggle('pill', 'More save options', icon('chevron'))}<span class="menu-items" role="menu">${actions.join('')}</span></span>`;
  }

  function seasonMark(items, season) {
    return { label: markSeasonLabel(items.filter(item => seasonKey(item) === season).every(item => completed(item.id))), detail: seasonLabel(season) };
  }

  function mark(items, target, season) {
    if (target.kind !== 'show') return `<button class="pill" data-complete="${esc(target.id)}">${icon('check')}${markLabel(completed(target.id))}</button>`;
    const choice = seasonMark(items, season);
    const toggle = `<button class="pill menu-toggle" data-menu aria-haspopup="menu" aria-expanded="false">${icon('check')}${markLabel(items.every(item => completed(item.id)))}${icon('chevron')}</button>`;
    return menu(toggle, `<span role="menu">${menuItem(`data-title-mark-season data-mark-season="${esc(season)}"`, choice.label, choice.detail)}
      ${menuItem('data-mark-show', markShowLabel(items.every(item => completed(item.id))))}</span>`, 'title-mark-menu popover');
  }

  function syncSeason(items, value) {
    const button = $('[data-title-mark-season]');
    const season = seasonKeys(items).find(key => String(key) === value);
    if (!button || season === undefined) return;
    const { label, detail } = seasonMark(items, season);
    button.dataset.markSeason = value;
    button.firstElementChild.firstChild.textContent = label;
    button.querySelector('small').textContent = detail;
  }

  function episodeMenu(item, items) {
    const index = items.indexOf(item);
    const earlier = items.slice(0, index).filter(entry => sameRun(entry, item) && !completed(entry.id)).length;
    const id = esc(item.id);
    return menu(menuToggle('icon-button', `More for ${episodeName(item)}`, icon('more')), `<span role="menu">
      ${api.offlineSave || api.offlineStatus ? saveButton(item, 'text-button', 'role="menuitem"') : ''}
      ${menuItem(`data-enqueue="${id}"`, 'Add to queue')}
      ${menuItem(`data-complete="${id}"`, markLabel(completed(item.id)))}
      ${earlier ? menuItem(`data-mark-before="${id}"`, 'Mark earlier episodes watched', `${earlier} ${earlier === 1 ? 'episode' : 'episodes'}`) : ''}
      ${subtitleButton(item, true)}</span>`, 'episode-menu popover');
  }

  async function paint(scope = $('#detail-overlay')) {
    if (!scope?.isConnected || !api.offlineStatus) return;
    const run = Symbol();
    scope.offlinePaint = run;
    const status = await api.offlineStatus();
    if (!scope.isConnected || scope.offlinePaint !== run) return;
    for (const button of scope.querySelectorAll('[data-offline-save]')) {
      const state = status.get(button.dataset.offlineSave) || 'idle';
      button.disabled = state !== 'idle' || !api.offlineSave;
      button.hidden = state === 'idle' && !api.offlineSave;
      button.innerHTML = icon(state === 'saved' ? 'check' : 'download') + `<span>${saveLabel(state, button.dataset.episode === 'true')}</span>`;
    }
    const remove = scope.querySelector('[data-offline-remove]');
    if (remove) remove.hidden = !remove.dataset.offlineRemove.split(',').some(id => status.get(id) === 'saved');
  }

  async function remove(ids) {
    if (!confirm('Remove from this device? The saved files are deleted. They stay in your library on the server.')) return;
    await api.offlineRemove(ids.split(','));
    await paint();
  }

  async function addSubtitle(id) {
    const result = await api.loadSubtitle(id);
    if (result) toast(result.warning || `Added “${result.track?.title || 'subtitles'}”. Pick it in the player’s subtitle list.`);
  }

  return { save, mark, syncSeason, episodeMenu, subtitleButton, paint, remove, addSubtitle };
}
