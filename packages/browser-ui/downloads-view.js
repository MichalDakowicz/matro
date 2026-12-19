// Markup for the download browser. Dynamic hues and progress are applied by paint():
// the page's content security policy blocks inline style attributes.
import { seedText } from './downloads-discovery.js';
import { episodeLabel, matchesEpisode, releaseName, transferLabel, transferRate } from '../core/client/download-text.js';
import { previewFacts } from '../core/client/download-rules.js';
import { coverSeed } from '../core/client/cover-seed.js';
export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const svg = body => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
export const icons = {
  movie: svg('<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M8 5v14M16 5v14"/>'),
  show: svg('<rect x="3" y="6" width="18" height="12" rx="2.5"/><path d="M8 21h8"/>'),
  search: svg('<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>'),
  check: svg('<path d="m5 12.5 4.5 4.5L19 7.5"/>')
};
export const paint = root => {
  root.querySelectorAll('[data-hue]').forEach(node => node.style.setProperty('--h', node.dataset.hue));
  root.querySelectorAll('[data-p]').forEach(node => { node.style.width = node.dataset.p + '%'; });
};
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const artworkPath = value => /^(?:\/api\/)?artwork\/(?:movie|tv)-\d+-(?:backdrop|poster)\.jpg$/.test(value || '');
function loadPoster(container, src, className) {
  if (!artworkPath(src) || container.querySelector(`.${className}`)?.getAttribute('src') === src) return;
  container.querySelector(`.${className}`)?.remove();
  const image = document.createElement('img');
  image.className = className; image.alt = ''; image.draggable = false; image.hidden = true;
  image.addEventListener('load', () => { image.hidden = false; container.classList.add('has-download-poster'); }, { once: true });
  image.addEventListener('error', () => { image.remove(); container.classList.remove('has-download-poster'); }, { once: true });
  container.prepend(image); image.src = src;
}
export function setCardPreview(card, metadata) {
  card.querySelector('.card-name').textContent = metadata.title;
  const cover = card.querySelector('.cover');
  cover.querySelector('.cover-title').textContent = metadata.title;
  const facts = card.querySelector('.card-meta');
  if (metadata.year && !card.dataset.titleYear) {
    facts.textContent = [metadata.year, facts.textContent].filter(Boolean).join(' · ');
    card.dataset.titleYear = metadata.year;
  }
  loadPoster(cover, metadata.poster, 'download-poster');
}

export function movieCard(movie, added) {
  const best = movie.torrents[0]?.quality;
  const { hue, variant } = coverSeed(movie.title);
  return `<button class="card download-movie" data-open-movie="${esc(movie.id)}" data-title-year="${esc(movie.year)}"><span class="cover art v${variant}" data-hue="${hue}" aria-hidden="true">${best ? `<span class="format-badge">${esc(best.toUpperCase())}</span>` : ''}${added ? `<span class="status-badge" title="Added">${icons.check}</span>` : ''}<span class="cover-title">${esc(movie.title)}</span></span><span class="card-name">${esc(movie.title)}</span><span class="card-meta">${esc([movie.year, plural(movie.torrents.length, 'release')].filter(Boolean).join(' · '))}</span></button>`;
}
export function showCard(show) {
  const { hue, variant } = coverSeed(show.title);
  return `<button class="card download-series" data-open-show="${esc(show.id)}" data-title-year="${esc(show.year)}"><span class="cover art v${variant}" data-hue="${hue}" aria-hidden="true">${show.indexed ? '' : '<span class="format-badge">NO INDEX</span>'}<span class="cover-title">${esc(show.title)}</span></span><span class="card-name">${esc(show.title)}</span><span class="card-meta">${esc([show.year, show.status, !show.indexed && 'No release index'].filter(Boolean).join(' · '))}</span></button>`;
}
export function discoveryCard(group) {
  const best = group.releases[0];
  const { hue, variant } = coverSeed(group.title);
  return `<button class="card download-discovery" data-open-discovery="${esc(group.key)}" data-title-year="${esc(group.year)}"><span class="cover art v${variant}" data-hue="${hue}" aria-hidden="true"><span class="cover-title">${esc(group.title)}</span></span><span class="card-name">${esc(group.title)}</span><span class="card-meta">${esc([group.year, plural(group.releases.length, 'release'), seedText(best.seeds)].filter(Boolean).join(' · '))}</span></button>`;
}
const thumb = (item, key) => {
  const { hue, variant } = coverSeed(key);
  return `<span class="xfer-thumb art v${variant}" data-hue="${hue}" aria-hidden="true">${artworkPath(item?.banner) ? `<img src="${esc(item.banner)}" alt="" draggable="false">` : ''}</span>`;
};
const removeButton = (hash, title) => `<button type="button" class="xfer-remove" data-remove-download="${esc(hash)}" aria-label="Remove ${esc(title)} from downloads" title="Remove download (keep files)">×</button>`;
// One row per transfer: cover, name, a quiet detail line and a hairline of progress. Paths live in the tooltip.
export function transferCard(item, job, seedLabel) {
  const percent = Math.round(item.progress * 100), done = ['ready', 'complete'].includes(job?.phase);
  const { title, detail } = releaseName(item.name ?? '');
  const state = transferLabel(item.state, item.progress);
  const where = [`Final: ${job?.finalRoot || item.savePath}`, item.temporaryPath && item.temporaryPath !== item.savePath && `Temporary: ${item.temporaryPath}`, job && seedLabel(job), done && `${job.selected} media/subtitle files · ${job.skipped} extras skipped`].filter(Boolean).join('\n');
  return `<div class="download-transfer xfer${item.progress >= 1 ? ' done' : ''}" title="${esc(where)}">${thumb(item, item.name)}
    <div class="xfer-text"><div class="xfer-line"><span class="card-name">${esc(title)}</span><span class="card-meta mono">${item.progress < 1 ? `${transferRate(item.speed)}${item.speed ? ' · ' : ''}${percent}%` : ''}</span></div>
    <span class="xfer-path">${esc([state, detail].filter(Boolean).join(' · '))}</span>${item.progress < 1 ? `<span class="progress-track" role="progressbar" aria-label="${esc(title)} download progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><span class="progress-fill" data-p="${percent}"></span></span>` : ''}</div>${removeButton(item.hash, title)}</div>`;
}
export function jobCard(job) {
  const code = job.kind === 'show' && job.episode > 0 ? ` · ${episodeLabel(job)}` : '';
  const title = job.title + code;
  const state = { error: 'Error', reconnecting: 'Reconnecting', queued: 'Queued' }[job.phase] || 'Preparing';
  const note = job.phase === 'reconnecting' ? 'Connection interrupted. Preparation will continue automatically when the server is available.'
    : job.error || (job.phase === 'queued' ? 'Waiting for a season download slot.' : 'Fetching metadata, selecting media and arranging files…');
  return `<div class="download-job xfer${job.phase === 'error' ? ' failed' : ''}">${thumb(job, job.title)}<div class="xfer-text"><div class="xfer-line"><span class="card-name">${esc(title)}</span><span class="card-meta">${state}</span></div><span class="xfer-path">${esc(note)}</span>${job.phase === 'error' ? `<button class="pill small" data-retry-job="${esc(job.id)}">Retry preparation</button>` : ''}</div>${removeButton(job.hash, title)}</div>`;
}

const dialogHead = (title, year) => `<div class="section-heading"><h2 id="download-detail-title"><span data-preview-title>${esc(title)}</span> <span class="dim year" data-preview-year>${esc(year)}</span></h2><button class="icon-button" data-close-detail aria-label="Close">×</button></div>`;
const previewSlot = (details, overview = '') => `<div class="download-preview" data-preview-detail>${details ? `<p class="dlg-meta">${esc(details)}</p>` : ''}${overview ? `<p class="muted lede">${esc(overview)}</p>` : ''}</div>`;
function seasonPicker(releases) {
  const seasons = [...new Set(releases.filter(release => Number.isInteger(release.season) && release.episode > 0 && !release.pack).map(release => release.season))].sort((a, b) => a - b);
  return seasons.length ? `<label class="download-episode-picker" hidden>Episode names <select data-preview-season><option value="">Choose a season</option>${seasons.map(season => `<option value="${season}">${season === 0 ? 'Specials' : `Season ${season}`}</option>`).join('')}</select></label>` : '';
}
const episodeName = item => Number.isInteger(item.season) && item.episode > 0 && !item.pack ? `<span data-episode-season="${item.season}" data-episode-number="${item.episode}"></span>` : '';
export function setDetailPreview(dialog, metadata, source) {
  dialog.querySelector('[data-preview-title]').textContent = metadata.title;
  dialog.querySelector('[data-preview-year]').textContent = metadata.year || source.year || '';
  const text = previewFacts(metadata, source), line = (value, cls = '') => value ? `<p class="dlg-meta${cls}">${esc(value)}</p>` : '';
  const slot = dialog.querySelector('[data-preview-detail]');
  slot.classList.remove('has-download-poster');
  slot.innerHTML = `<div>${line(text.facts)}<p class="muted lede">${esc(text.overview)}</p>${line(text.aliases, ' download-aliases')}${line(text.cast)}${line(text.credit, ' download-credit')}</div>`;
  loadPoster(slot, metadata.poster, 'download-detail-poster');
  const aliasButton = dialog.querySelector('[data-preview-aliases]');
  if (aliasButton) aliasButton.hidden = !text.aliases;
  const seasonPicker = dialog.querySelector('.download-episode-picker');
  if (seasonPicker) seasonPicker.hidden = metadata.type !== 'tv';
  for (const node of dialog.querySelectorAll('[data-episode-season]')) {
    const { episodeSeason, episodeNumber } = node.dataset;
    const name = metadata.episodes?.[episodeSeason]?.[episodeNumber]?.name;
    node.textContent = name ? ` · ${name}` : '';
  }
}
function releaseRow({ label, hash, selectionId, batchId, packId, note, extra = '', disabled, text, cls = '', hints = {} }) {
  return `<div class="download-release${cls}"${Object.entries(hints).map(([key, value]) => ` data-${key}="${esc(value)}"`).join('')}><span><strong>${label}${extra}</strong>${note}</span><button class="pill small" ${hash ? `data-release="${esc(hash)}"` : ''}${selectionId ? ` data-selection="${esc(selectionId)}"` : ''}${batchId ? ` data-season-batch="${esc(batchId)}"` : ''}${packId ? ` data-season-pack="${esc(packId)}"` : ''} ${disabled ? 'disabled' : ''}>${text}</button></div>`;
}
export function movieDetail(movie, { target, label, configured, sending, sent, upgrade, qualityHeight }) {
  return `${dialogHead(movie.title, movie.year)}${previewSlot(movie.language || 'Language unavailable', movie.overview || 'No description available.')}
    <p class="release-heading">${plural(movie.torrents.length, 'release')} · choose quality</p>${movie.torrents.map(item => {
      const key = `${target}:${item.hash}`, pending = sending.has(key), added = sent.has(key), higher = !upgrade || qualityHeight(item.quality) > upgrade.current.resolution;
      return releaseRow({ label: esc([item.quality, item.type, item.codec].filter(Boolean).join(' · ')), hash: item.hash, note: `<small>${esc(item.size)} · ${item.seeds} seeds · ${item.peers} peers</small>`, extra: upgrade ? `<span class="quality-badge">${higher ? 'Higher resolution' : 'Not higher resolution'}</span>` : '', disabled: !configured || pending || added || !higher, text: pending ? 'Sending…' : added ? 'Added' : upgrade ? `Upgrade on ${label}` : `Download to ${label}` });
    }).join('')}${configured ? '' : '<p class="dim detail-note">Connect this destination in Download settings first.</p>'}`;
}
function seasonResult(data, { target, label, configured, sending, sent, searching }) {
  const { season, from, pack, batch, expected, coverage, nextPage, warning } = data;
  const code = from ? `Season ${season} from episode ${from}` : `Season ${season}`;
  const packs = data.packs ?? (pack ? [pack] : []);
  const row = (item, isPack) => {
    const key = `${target}:${isPack ? item.hash : item.id}`;
    return releaseRow({
      label: `${esc(code)} · ${esc(item.quality)}`, hash: isPack ? item.hash : undefined, packId: item.packId, batchId: isPack ? undefined : item.id,
      note: isPack ? `<small class="series-release-title">${esc(item.title)}</small><small>${esc([item.provider, item.size, seedText(item.seeds), item.verified && plural(expected, 'verified episode')].filter(Boolean).join(' · '))}</small>` : `<small>${item.count} episodes from ${esc(item.group)} · up to two transfers at a time</small>`,
      disabled: !configured || searching || sending.has(key) || sent.has(key),
      text: sending.has(key) ? 'Sending…' : sent.has(key) ? (isPack ? 'Added' : 'Queued') : `Download ${from ? 'episodes' : 'season'} to ${label}`
    });
  };
  const rows = packs.length ? packs.map(item => row(item, true)).join('') : batch ? row(batch, false) : `<p class="dim detail-note">${expected ? `No full-season pack found. Found ${coverage} of ${expected} episodes from a matching release group for ${code}.` : `No numbered episodes are listed for ${code}.`}</p>`;
  return `${rows}${warning ? `<p class="dim detail-note" role="status">${esc(warning)}</p>` : ''}${nextPage ? `<button type="button" class="text-button" id="season-more" ${searching ? 'disabled' : ''}>Search older releases for this season</button>` : ''}`;
}
const seasonSection = context => `<p class="detail-note" role="status" data-season-notice ${context.seasonNotice ? '' : 'hidden'}>${esc(context.seasonNotice)}</p>${context.seasonDownload ? seasonResult(context.seasonDownload, context) : ''}`;
function seasonFilters(filters, { anime, searching, quality = false }) {
  const qualities = ['480p', '576p', '720p', '1080p', '1440p', '2160p'];
  return `<form id="series-filter-form" class="series-filters"><div class="fields">
    <label class="field">Season<input name="season" type="number" min="0" max="99" required value="${esc(filters.season)}"></label>
    <label class="field">${anime ? 'Episode or absolute number' : 'Episode'}<input name="episode" type="number" min="1" max="${anime ? 9999 : 999}" value="${esc(filters.episode)}"></label></div>
    ${quality ? `<div class="chip-row" role="group" aria-label="Resolution"><button type="button" class="chip" data-series-quality="" aria-pressed="${!filters.quality}">All resolutions</button>${qualities.map(value => `<button type="button" class="chip" data-series-quality="${value}" aria-pressed="${filters.quality === value}">${value}</button>`).join('')}</div>` : ''}
    <div class="show-actions"><button class="pill primary small" id="find-season-download" ${searching ? 'disabled' : ''}>Find season download</button><button class="pill small" id="find-episode-download" ${searching ? 'disabled' : ''}>Search episode</button></div></form>`;
}
export function seriesDetail(show, data, filters, context) {
  const { target, label, configured, sending, sent, searching } = context;
  const intro = `${dialogHead(show.title, show.year)}${previewSlot([show.language, show.status, ...(show.genres || [])].filter(Boolean).join(' · '), show.overview || show.summary)}`;
  const credit = `<p class="series-credit dim">Metadata from TVmaze · summaries shortened · <button class="text-button" data-series-source="${esc(show.id)}">TVmaze source</button> <button class="text-button" data-series-source="license">CC BY-SA 4.0</button></p>`;
  if (!show.indexed) return `${intro}<p class="muted detail-note">No release index is available for this series. You can add a series magnet on the Downloads page.</p>${credit}`;
  const rows = data ? (data.releases.length ? data.releases.map(item => {
    const key = `${target}:${item.hash}`, code = episodeLabel({ ...item, downloadKind: 'show' }, { seriesIndex: true });
    return releaseRow({ label: `${esc(code)}${episodeName(item)} · ${esc(item.quality)} ${esc(item.codec)}`, hash: item.hash, note: `<small class="series-release-title">${esc(item.title)}</small><small>${esc(item.size)} · ${item.seeds} seeds · ${item.peers} peers</small>`, cls: ' series-release', disabled: !configured || sending.has(key) || sent.has(key) || searching, text: sent.has(key) ? 'Added' : sending.has(key) ? 'Sending…' : `Download to ${label}` });
  }).join('') : '<p class="muted detail-note">No releases for this episode on the scanned pages.</p>') : '';
  return `${intro}
    ${seasonFilters(filters, { searching, quality: true })}
    ${seasonSection(context)}
    ${data?.releases.length ? `<p class="release-heading">Episode releases</p>${seasonPicker(data.releases)}` : ''}${rows}
    ${data?.nextPage ? `<div class="show-actions"><button class="pill" id="series-more" ${searching ? 'disabled' : ''}>More episode releases</button></div>` : ''}
    ${data && Number(context.episodeSearch?.episode) > 1 ? `<button class="text-button" id="season-from-episode" ${searching ? 'disabled' : ''}>Find season from episode ${esc(context.episodeSearch.episode)}</button>` : ''}
    ${credit}`;
}
function animeFilters(releases) {
  const filters = [['quality', 'Resolution', 'Any resolution'], ['audio', 'Audio hint', 'Any audio'], ['subtitles', 'Subtitle hint', 'Any subtitles']];
  const hints = { quality: releases.map(item => item.quality === 'Unknown' ? '' : item.quality), audio: releases.map(item => item.audioHint), subtitles: releases.map(item => item.subtitleHint) };
  const inputs = filters.map(([field, label, any]) => {
    const values = [...new Set(hints[field].filter(Boolean))].sort();
    return values.length ? `<label>${label}<select data-release-filter="${field}"><option value="">${any}</option>${values.map(value => `<option>${esc(value)}</option>`).join('')}</select></label>` : '';
  }).join('');
  return inputs ? `<div class="anime-release-filters" role="group" aria-label="Filter anime releases">${inputs}</div><p class="sr-only" data-filter-status role="status"></p>` : '';
}
export function discoveryDetail(group, filters, episodeSearch, context) {
  const { target, label, configured, sending, sent, upgrade, qualityHeight, storage } = context;
  const series = group.downloadKind === 'show';
  const releases = !series ? group.releases : episodeSearch ? group.releases.filter(item => matchesEpisode(item, episodeSearch)) : [];
  const rows = releases.map(item => {
    const key = `${target}:${item.hash || item.selectionId}`, pending = sending.has(key), added = sent.has(key);
    const higher = !upgrade || qualityHeight(item.quality) > upgrade.current.resolution;
    const hints = [item.audioHint, item.subtitleHint].filter(Boolean);
    const destination = `<small class="release-destination" title="${esc(storage?.[item.downloadKind === 'movie' ? 'movieRoot' : 'showRoot'])}">${item.downloadKind === 'movie' ? 'Movie folder' : 'Series folder'}</small>`;
    const choose = item.canChooseDownloadKind ? `<label class="download-release-kind">Save as <select data-release-kind><option value="show">Series</option><option value="movie">Movie</option></select></label>` : destination;
    return releaseRow({ label: esc([episodeLabel(item), item.quality === 'Unknown' ? 'Resolution unknown' : item.quality].filter(Boolean).join(' · ')),
      extra: episodeName(item), hash: item.hash, selectionId: item.selectionId, cls: ' discovery-release',
      note: `<small class="series-release-title">${esc(item.releaseTitle)}</small><small>${esc([item.provider, item.size, seedText(item.seeds), item.peers == null ? '' : plural(item.peers, 'peer')].filter(Boolean).join(' · '))}</small>${hints.length ? `<small>${esc(hints.join(' · '))} (release label, unverified)</small>` : ''}${choose}`,
      hints: { quality: item.quality, audio: item.audioHint, subtitles: item.subtitleHint },
      disabled: !configured || pending || added || !higher, text: pending ? 'Sending…' : added ? 'Added' : upgrade ? `Upgrade on ${label}` : `Download to ${label}`,
    });
  }).join('');
  return `${dialogHead(group.title, group.year)}${previewSlot('')}${group.kind === 'anime' ? '<button class="text-button" data-preview-aliases hidden>Search with alternate titles</button>' : ''}
    ${series ? seasonFilters(filters, { anime: group.kind === 'anime', searching: context.searching }) + seasonSection(context) : ''}
    ${releases.length ? `<p class="release-heading">${series ? 'Episode releases' : plural(releases.length, 'release')} · most seeded first</p>${group.kind === 'anime' ? animeFilters(releases) : ''}${seasonPicker(releases)}${rows}<p class="muted detail-note" data-no-release-matches hidden>No releases match these filters.</p>` : episodeSearch ? '<p class="muted detail-note">No matching releases for this episode.</p>' : ''}
    ${configured ? '' : '<p class="dim detail-note">Connect this destination in Download settings first.</p>'}`;
}
export function upgradePanel(upgrade) {
  return `<section class="download-comparison"><div class="section-heading"><h2>${esc(upgrade.title)} · compare editions</h2><button id="close-upgrade" class="text-button">Browse all movies</button></div><p class="note">Your current edition is ${upgrade.current.width} × ${upgrade.current.height}. Only higher-resolution releases are enabled below. The previous file is kept; higher resolution alone does not guarantee a better encode.</p><div class="edition-grid">${upgrade.editions.map(item => `<article class="edition-card"><h3>${esc(item.name || 'Unavailable edition')}${item.favorite ? ' · Favorite' : ''}</h3>${item.error ? `<p class="download-error">${esc(item.error)}</p>` : `<dl><dt>Resolution</dt><dd>${item.width} × ${item.height}</dd><dt>Codec</dt><dd>${esc(item.codec)}</dd><dt>File size</dt><dd>${(item.size / 1073741824).toFixed(2)} GiB</dd><dt>Average data rate</dt><dd>${(item.size * 8 / item.duration / 1000000).toFixed(1)} Mb/s</dd></dl><div class="show-actions"><button class="pill small" data-edition-play="${item.id}">Play this edition</button><button class="pill small" data-edition-favorite="${item.id}" ${item.favorite ? 'disabled' : ''}>${item.favorite ? 'Saved favorite' : 'Make favorite'}</button></div>`}</article>`).join('')}</div><button class="text-button" id="refresh-editions">Refresh editions</button></section>`;
}
