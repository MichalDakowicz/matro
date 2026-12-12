// The Save offline dialog: which episodes, which audio, which subtitles, and how big. Plain groups under quiet headings, no
// boxes. Native <select>s here become the shared dropdown (browser-ui/select.js); choices are chips and checkboxes.
import { dialog, h, languageName } from './dom.js';
import { estimateSaveBytes, qualityOptions } from '../../../packages/core/client/quality.js';
import { formatBytes } from '../../../packages/core/client/media-text.js';

const audioName = track => [languageName(track.language), track.title].filter(Boolean).join(' · ') || `Track ${track.index}`;
// A chip says the language; the track's own title joins it only when two tracks share a language.
const chipName = (track, all) => [languageName(track.language), all.filter(other => other.language === track.language).length > 1 && track.title].filter(Boolean).join(' · ') || track.title || `Track ${track.index}`;
const MORE_AFTER = 8;
// An episode already on the device or on its way there cannot be picked again.
const locked = episode => episode.saved || episode.saving;

/**
 * @param {{ title: string, info: { audio: any[], subtitles: any[], video?: any }, start: { audio: number|null, burn: number|null }, wanted: number|null,
 *   ids: string[], episodes: { id: string, season: string|number, seasonName: string, code: string, name: string, saved: boolean, saving?: boolean }[]|null,
 *   lookup?: (id: string) => { size?: number, duration?: number } | undefined, multiAudio?: boolean }} options // multiAudio: false on a server that keeps one audio track, so the choice is single
 * @returns {Promise<null | { ids: string[], audio: number|null, extraAudio: number[], burn: number|null, quality: string, subtitles: number[]|undefined }>}
 */
export function saveDialog({ title, info, start, wanted, ids, episodes, lookup, multiAudio = true }) {
  const text = info.subtitles.filter(track => track.text && !track.bitmap), bitmaps = info.subtitles.filter(track => track.bitmap);
  // At least one audio track stays picked; the player's own start is picked first. The first kept track is the one the copy opens with.
  const audio = new Set([start.audio ?? info.audio[0]?.index].filter(index => index != null));
  const chosen = () => { const order = info.audio.map(track => track.index).filter(index => audio.has(index)); return audio.has(start.audio) ? [start.audio, ...order.filter(index => index !== start.audio)] : order; };
  // Few tracks: keep them all. Many: the language the player would open with, so the choice is short.
  const home = text.find(track => track.index === wanted)?.language ?? text[0]?.language;
  const subtitles = new Set((text.length <= 3 ? text : text.filter(track => track.language === home)).map(track => track.index));
  const byId = episodes && new Map(episodes.map(episode => [episode.id, episode]));
  const picked = new Set(episodes ? ids.filter(id => byId.has(id) && !locked(byId.get(id))) : ids);
  const group = (heading, ...children) => h('section', { class: 'save-group' }, h('h3', {}, heading), ...children);
  const start$ = h('button', { class: 'pill primary', type: 'submit' }, 'Start download');
  // Two things depend on what is picked: the episode boxes and the resolution sizes. Subtitles and audio touch only their own group (and the sizes, for audio).
  const refreshEpisodes = [], refreshSizes = [];
  const changed = () => { start$.disabled = !picked.size; refreshEpisodes.forEach(run => run()); refreshSizes.forEach(run => run()); };

  const episodeGroup = () => {
    // One pass: seasons in order, each with its episodes.
    const seasons = new Map();
    for (const episode of episodes) { if (!seasons.has(episode.season)) seasons.set(episode.season, { name: episode.seasonName, list: [] }); seasons.get(episode.season).list.push(episode); }
    const count = h('small', {}), all = episodes.filter(episode => !locked(episode));
    const set = (list, on) => { for (const episode of list) on ? picked.add(episode.id) : picked.delete(episode.id); changed(); };
    refreshEpisodes.push(() => { count.textContent = `${picked.size} selected`; });
    return group([h('span', {}, 'Episodes'), count],
      h('button', { class: 'text-button', type: 'button', onclick: () => set(all, true) }, 'All'),
      h('button', { class: 'text-button', type: 'button', onclick: () => set(all, false) }, 'None'),
      h('div', { class: 'save-seasons' }, [...seasons].map(([key, { name, list }]) => {
        const free = list.filter(episode => !locked(episode));
        const box = h('input', { type: 'checkbox', 'aria-label': name, disabled: !free.length, onchange: () => set(free, box.checked) });
        const tally = h('small', {});
        // A season opens when it is the only one or holds a ticked episode; the rest build their rows when first opened.
        const open = seasons.size === 1 || free.some(episode => picked.has(episode.id));
        let built = false;
        const body = h('div', { class: 'save-episodes', hidden: !open });
        const build = () => {
          if (built) return; built = true;
          body.append(...list.map(episode => {
            const row = h('input', { type: 'checkbox', checked: picked.has(episode.id), disabled: locked(episode), onchange: () => set([episode], row.checked) });
            refreshEpisodes.push(() => { row.checked = picked.has(episode.id); });
            return h('label', { class: 'save-episode' }, row, h('span', { class: 'save-code' }, episode.code), h('span', { class: 'save-name' }, episode.name), locked(episode) ? h('small', {}, episode.saved ? 'Saved' : 'Saving…') : null);
          }));
        };
        if (open) build();
        const toggle = h('button', { class: 'save-season-toggle', type: 'button', 'aria-expanded': String(open),
          onclick: () => { const now = toggle.getAttribute('aria-expanded') !== 'true'; toggle.setAttribute('aria-expanded', String(now)); if (now) build(); body.hidden = !now; } },
        h('span', {}, name), tally);
        refreshEpisodes.push(() => {
          const have = free.filter(episode => picked.has(episode.id)).length;
          box.checked = !!free.length && have === free.length; box.indeterminate = have > 0 && have < free.length;
          tally.textContent = free.length ? `${have} of ${free.length}` : list.every(episode => episode.saved) ? 'Saved' : 'Saving…';
        });
        return h('div', { class: 'save-season' }, h('div', { class: 'save-season-head' }, box, toggle), body);
      })));
  };

  const audioGroup = () => {
    const count = h('small', {}), chips = info.audio.map(track => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(audio.has(track.index)),
      onclick: () => {
        if (!multiAudio) { audio.clear(); audio.add(track.index); } else if (audio.has(track.index)) { if (audio.size > 1) audio.delete(track.index); } else audio.add(track.index);
        paint(); refreshSizes.forEach(run => run());
      } }, audioName(track)));
    const paint = () => { count.textContent = multiAudio ? `${audio.size} selected` : ''; chips.forEach((chip, i) => chip.setAttribute('aria-pressed', String(audio.has(info.audio[i].index)))); };
    paint();
    return group([h('span', {}, 'Audio'), count], h('div', { class: 'chip-row', role: 'group', 'aria-label': 'Audio tracks to save' }, chips));
  };

  const subtitleGroup = () => {
    // Picked chips come first, so none of them is ever behind "+N more".
    const order = [...text.filter(track => subtitles.has(track.index)), ...text.filter(track => !subtitles.has(track.index))];
    const count = h('small', {}), chips = order.map(track => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(subtitles.has(track.index)),
      onclick: () => { subtitles.has(track.index) ? subtitles.delete(track.index) : subtitles.add(track.index); paint(); } }, chipName(track, text)));
    let open = false;
    const more = chips.length > MORE_AFTER && h('button', { class: 'chip', type: 'button', 'aria-expanded': 'false', onclick: () => { open = !open; paint(); } }, '');
    const paint = () => {
      count.textContent = subtitles.size ? `${subtitles.size} selected` : 'None';
      chips.forEach((chip, i) => { chip.setAttribute('aria-pressed', String(subtitles.has(order[i].index))); chip.hidden = !!more && i >= MORE_AFTER && !open && !subtitles.has(order[i].index); });
      if (more) { const hidden = chips.length - MORE_AFTER - chips.slice(MORE_AFTER).filter((_, i) => subtitles.has(order[i + MORE_AFTER].index)).length; more.setAttribute('aria-expanded', String(open)); more.textContent = open ? 'Fewer' : `+${hidden} more`; more.hidden = !open && hidden < 1; }
    };
    paint();
    return group([h('span', {}, 'Subtitles'), count], h('div', { class: 'chip-row', role: 'group', 'aria-label': 'Subtitles to save' }, chips, more || null));
  };

  const burn = bitmaps.length && h('select', { 'aria-label': 'Burn in image subtitles' }, h('option', { value: '' }, 'None'), bitmaps.map(track => h('option', { value: track.index, selected: track.index === start.burn }, audioName(track))));
  // Resolution, with what the picked episodes would take together at each one (an estimate from file size, length and the tier's bitrate cap).
  // Tiers at or above the picture's height are not offered; when only Original is left there is nothing to choose, so it reads as text.
  const tiers = info.video ? qualityOptions(info.video, multiAudio) : []; // multiAudio is the api 3 gate, which is also where 1440p arrives
  const quality = tiers.length > 1 && h('select', { 'aria-label': 'Resolution' }, tiers.map(tier => h('option', { value: tier.id }, tier.label)));
  const only = tiers.length === 1 && h('span', { class: 'save-value' });
  if (quality || only) refreshSizes.push(() => {
    const dropped = info.audio.filter(track => !audio.has(track.index));
    const say = id => {
      const bytes = [...picked].reduce((sum, key) => sum + estimateSaveBytes(lookup?.(key), id, dropped, audio.size - 1), 0);
      return [...(id === 'original' ? ['Original', info.video.height && `${info.video.height}p`] : [id]), bytes > 0 && formatBytes(bytes)].filter(Boolean).join(' · ');
    };
    for (const option of quality ? quality.options : []) option.textContent = say(option.value);
    if (only) only.textContent = say('original');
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
  burn || quality || only ? h('section', { class: 'save-group' }, burn ? field('Burn in image subtitles', burn) : null, quality || only ? field('Resolution', quality || only) : null) : null,
  ids.length > 1 || (episodes && episodes.length > 1) ? h('p', { class: 'save-note' }, 'Tracks are taken from the first episode. Other episodes use matching tracks where they have them.') : null,
  h('div', { class: 'show-actions' }, start$));
  const box = dialog(title, form);
  changed();
  return box.done;
}
