// The Save offline dialog: which episodes, which audio, which subtitles, and how big. Plain groups under quiet headings, no
// boxes. Native <select>s here become the shared dropdown (browser-ui/select.js); choices are chips and checkboxes.
import { dialog, h, languageName } from './dom.js';
import { estimateSaveBytes, qualityOptions } from '../../../packages/core/client/quality.js';
import { formatBytes } from '../../../packages/core/client/media-text.js';

const audioName = track => [languageName(track.language), track.title].filter(Boolean).join(' · ') || `Track ${track.index}`;
// A chip says the language; the track's own title joins it only when two tracks share a language.
const chipName = (track, all) => [languageName(track.language), all.filter(other => other.language === track.language).length > 1 && track.title].filter(Boolean).join(' · ') || track.title || `Track ${track.index}`;
const MORE_AFTER = 8;

/**
 * @param {{ title: string, info: { audio: any[], subtitles: any[], video?: any }, start: { audio: number|null, burn: number|null }, wanted: number|null,
 *   ids: string[], episodes: { id: string, season: string|number, seasonName: string, code: string, name: string, saved: boolean }[]|null }} options
 * @returns {Promise<null | { ids: string[], audio: number|null, extraAudio: number[], burn: number|null, quality: string, subtitles: number[]|undefined }>}
 */
export function saveDialog({ title, info, start, wanted, ids, episodes, lookup }) {
  const text = info.subtitles.filter(track => track.text && !track.bitmap), bitmaps = info.subtitles.filter(track => track.bitmap);
  // At least one audio track stays picked; the player's own start is picked first. The first kept track is the one the copy opens with.
  const audio = new Set([start.audio ?? info.audio[0]?.index].filter(index => index != null));
  const chosen = () => { const order = info.audio.map(track => track.index).filter(index => audio.has(index)); return audio.has(start.audio) ? [start.audio, ...order.filter(index => index !== start.audio)] : order; };
  // Few tracks: keep them all. Many: the language the player would open with, so the choice is short.
  const home = text.find(track => track.index === wanted)?.language ?? text[0]?.language;
  const subtitles = new Set((text.length <= 3 ? text : text.filter(track => track.language === home)).map(track => track.index));
  const picked = new Set(episodes ? ids.filter(id => episodes.some(episode => episode.id === id && !episode.saved)) : ids);
  const group = (heading, ...children) => h('section', { class: 'save-group' }, h('h3', {}, heading), ...children);
  const start$ = h('button', { class: 'pill primary', type: 'submit' }, 'Start download');
  const refresh = [];
  const changed = () => { start$.disabled = !picked.size; refresh.forEach(run => run()); };

  const episodeGroup = () => {
    const seasons = [...new Map(episodes.map(episode => [episode.season, episode.seasonName]))];
    const count = h('small', {}), all = episodes.filter(episode => !episode.saved);
    const set = (list, on) => { for (const episode of list) on ? picked.add(episode.id) : picked.delete(episode.id); changed(); };
    refresh.push(() => { count.textContent = `${picked.size} selected`; });
    return group([h('span', {}, 'Episodes'), count],
      h('button', { class: 'text-button', type: 'button', onclick: () => set(all, true) }, 'All'),
      h('button', { class: 'text-button', type: 'button', onclick: () => set(all, false) }, 'None'),
      h('div', { class: 'save-seasons' }, seasons.map(([key, name]) => {
        const list = episodes.filter(episode => episode.season === key), free = list.filter(episode => !episode.saved);
        const box = h('input', { type: 'checkbox', 'aria-label': name, disabled: !free.length, onchange: () => set(free, box.checked) });
        const tally = h('small', {});
        const toggle = h('button', { class: 'save-season-toggle', type: 'button', 'aria-expanded': String(seasons.length === 1 || (free.some(episode => picked.has(episode.id)) && !free.every(episode => picked.has(episode.id)))),
          onclick: () => { const open = toggle.getAttribute('aria-expanded') !== 'true'; toggle.setAttribute('aria-expanded', String(open)); body.hidden = !open; } },
        h('span', {}, name), tally);
        const body = h('div', { class: 'save-episodes', hidden: toggle.getAttribute('aria-expanded') !== 'true' }, list.map(episode => {
          const row = h('input', { type: 'checkbox', checked: picked.has(episode.id), disabled: episode.saved, onchange: () => set([episode], row.checked) });
          refresh.push(() => { row.checked = picked.has(episode.id); });
          return h('label', { class: 'save-episode' }, row, h('span', { class: 'save-code' }, episode.code), h('span', { class: 'save-name' }, episode.name), episode.saved ? h('small', {}, 'Saved') : null);
        }));
        refresh.push(() => {
          const have = free.filter(episode => picked.has(episode.id)).length;
          box.checked = !!free.length && have === free.length; box.indeterminate = have > 0 && have < free.length; tally.textContent = `${have} of ${free.length}`;
        });
        return h('div', { class: 'save-season' }, h('div', { class: 'save-season-head' }, box, toggle), body);
      })));
  };

  const audioGroup = () => {
    const count = h('small', {}), chips = info.audio.map(track => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(audio.has(track.index)),
      onclick: () => { if (audio.has(track.index)) { if (audio.size > 1) audio.delete(track.index); } else audio.add(track.index); refresh.forEach(run => run()); } }, audioName(track)));
    refresh.push(() => { count.textContent = `${audio.size} selected`; chips.forEach((chip, i) => chip.setAttribute('aria-pressed', String(audio.has(info.audio[i].index)))); });
    return group([h('span', {}, 'Audio'), count], h('div', { class: 'chip-row', role: 'group', 'aria-label': 'Audio tracks to save' }, chips));
  };

  const subtitleGroup = () => {
    const count = h('small', {}), chips = text.map(track => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(subtitles.has(track.index)),
      onclick: () => { subtitles.has(track.index) ? subtitles.delete(track.index) : subtitles.add(track.index); refresh.forEach(run => run()); } }, chipName(track, text)));
    refresh.push(() => { count.textContent = subtitles.size ? `${subtitles.size} selected` : 'None'; chips.forEach((chip, i) => chip.setAttribute('aria-pressed', String(subtitles.has(text[i].index)))); });
    const more = chips.length > MORE_AFTER && h('button', { class: 'chip', type: 'button', 'aria-expanded': 'false', onclick: () => {
      const open = more.getAttribute('aria-expanded') !== 'true'; more.setAttribute('aria-expanded', String(open)); more.textContent = open ? 'Fewer' : `+${chips.length - MORE_AFTER} more`;
      chips.slice(MORE_AFTER).forEach(chip => { chip.hidden = !open; });
    } }, `+${chips.length - MORE_AFTER} more`);
    if (more) chips.slice(MORE_AFTER).forEach(chip => { chip.hidden = true; });
    return group([h('span', {}, 'Subtitles'), count], h('div', { class: 'chip-row', role: 'group', 'aria-label': 'Subtitles to save' }, chips, more || null));
  };

  const burn = bitmaps.length && h('select', { 'aria-label': 'Burn in image subtitles' }, h('option', { value: '' }, 'None'), bitmaps.map(track => h('option', { value: track.index, selected: track.index === start.burn }, audioName(track))));
  // Resolution, with what the picked episodes would take together at each one (an estimate from file size, length and the tier's bitrate cap).
  const quality = info.video && h('select', { 'aria-label': 'Resolution' }, qualityOptions(info.video).map(tier => h('option', { value: tier.id }, tier.label)));
  if (quality) refresh.push(() => {
    const dropped = info.audio.filter(track => !audio.has(track.index));
    for (const option of quality.options) {
      const bytes = [...picked].reduce((sum, id) => sum + estimateSaveBytes(lookup?.(id), option.value, dropped, audio.size - 1), 0);
      const name = option.value === 'original' ? ['Original', info.video.height && `${info.video.height}p`] : [option.value];
      option.textContent = [...name, bytes > 0 && formatBytes(bytes)].filter(Boolean).join(' · ');
    }
  });
  const field = (label, select) => h('label', { class: 'save-field' }, h('span', {}, label), select);

  const form = h('form', { class: 'save-dialog', onsubmit: event => {
    event.preventDefault();
    if (!picked.size) return;
    const [first = null, ...extraAudio] = chosen();
    box.close({ ids: (episodes ? episodes.filter(episode => picked.has(episode.id)).map(episode => episode.id) : ids), audio: first, extraAudio, burn: burn && burn.value !== '' ? Number(burn.value) : null,
      quality: quality?.value || 'original', subtitles: text.length ? [...subtitles] : undefined });
  } },
  episodes && episodes.length > 1 ? episodeGroup() : null,
  info.audio.length > 1 ? audioGroup() : null,
  text.length ? subtitleGroup() : null,
  burn || quality ? h('section', { class: 'save-group' }, burn ? field('Burn in image subtitles', burn) : null, quality ? field('Resolution', quality) : null) : null,
  ids.length > 1 || (episodes && episodes.length > 1) ? h('p', { class: 'save-note' }, 'Tracks are taken from the first episode. Other episodes use matching tracks where they have them.') : null,
  h('div', { class: 'show-actions' }, start$));
  const box = dialog(title, form);
  changed();
  return box.done;
}
