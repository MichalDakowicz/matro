import { enhanceIn } from './select.js';
import glyphs from './icons.json' with { type: 'json' };
const glyph = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${glyphs[name]}</svg>`;
import { createSettingsDialog } from './downloads-settings.js';
import { esc, icons, paint, movieCard, showCard, discoveryCard, transferCard, jobCard, movieDetail, seriesDetail, discoveryDetail, setCardPreview, setDetailPreview, upgradePanel } from './downloads-view.js';
import { groupReleases, kinds, previewTitle } from './downloads-discovery.js';
import { addMessage, MAGNET_ADDED, reconnectDelay, RECONNECTING, SEED_COPY, temporaryError } from '../core/client/download-rules.js';
import { releaseName } from '../core/client/download-text.js';
import { failure, plainNotice } from '../core/client/playback-status.js';
const posterBatch = 24;
const qualityHeight = value => /4k/i.test(value) ? 2160 : +(String(value).match(/(\d{3,4})p/i)?.[1] || 0);
const seedLabel = job => job.seed ? 'Seed after completion' : 'Stop after completion';
function removeChoice(title) {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog'); dialog.className = 'download-seed-dialog';
    dialog.setAttribute('aria-label', 'Remove download?');
    dialog.innerHTML = `<h2>Remove download?</h2><p>${esc(title)}</p><p>The transfer will stop and disappear from Downloads. Downloaded files stay on disk.</p><div class="show-actions"><button class="pill primary" data-remove-confirm>Remove download</button><button class="pill" data-remove-cancel autofocus>Keep download</button></div>`;
    let confirmed = false;
    dialog.addEventListener('click', event => {
      if (event.target.closest('[data-remove-confirm]')) { confirmed = true; dialog.close(); }
      else if (event.target === dialog || event.target.closest('[data-remove-cancel]')) dialog.close();
    });
    dialog.addEventListener('close', () => { dialog.remove(); resolve(confirmed); }, { once: true });
    document.body.append(dialog); dialog.showModal();
  });
}
const noFilters = () => ({ season: '1', episode: '', quality: '' });
function askSeed() {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog'); dialog.className = 'download-seed-dialog';
    dialog.setAttribute('aria-label', SEED_COPY.title);
    const { title, shares, stops, remember, yes, no, cancel } = SEED_COPY;
    dialog.innerHTML = `<h2>${title}</h2><p>${shares}</p><p>${stops}</p><label><input type="checkbox" id="remember-seeding" checked> ${remember}</label><div class="show-actions"><button class="pill primary" data-seed="yes">${yes}</button><button class="pill" data-seed="no">${no}</button><button class="text-button" data-seed="cancel">${cancel}</button></div>`;
    let choice = null;
    dialog.addEventListener('click', event => { const value = event.target.closest('[data-seed]')?.dataset.seed; if (!value) return; choice = value === 'cancel' ? null : { seed: value === 'yes', rememberSeed: dialog.querySelector('input').checked }; dialog.close(); });
    dialog.addEventListener('close', () => { dialog.remove(); resolve(choice); }, { once: true });
    document.body.append(dialog); dialog.showModal();
  });
}

export function createDownloadBrowser(api, { play = () => {} } = {}) {
  let embedded = false, pane = false; // inside Settings the page already has its title; beside requests it is a pane
  const hostOnly = api.downloadHostOnly === true;
  const labels = hostOnly ? { server: 'the server' } : { local: 'This PC', server: 'Server' };
  const defaults = hostOnly ? { server: 'http://127.0.0.1:8080' } : { local: 'http://127.0.0.1:8080', server: '' };
  let config = { local: null, server: null }, target = localStorage.getItem('download-destination') === 'server' ? 'server' : 'local';
  if (hostOnly) target = 'server';
  let results = null, query = '', searchText = '', message = '', searching = false, requestedSeries = null;
  let container, detail, settings, timer, mountId = 0, searchId = 0, listId = 0, open = null;
  let list = [], jobs = [], listError = '', loaded = false, refreshing = false, upgrade = null, searchOnMount = false;
  let listRetryable = false, connectionFailures = 0, nextRefreshAt = 0;
  const savedKind = localStorage.getItem('download-kind');
  let kind = Object.hasOwn(kinds, savedKind) ? savedKind : 'movie', seriesQuery = '', animeQuery = '', seriesShows = null, seriesSelected = null, seriesData = null, seriesFilters = noFilters();
  const catalogs = Object.fromEntries(Object.keys(kinds).map(key => [key, { mode: 'search', value: '', response: null, pending: false, id: 0, limit: posterBatch, error: '', aliases: [] }]));
  let groups = [], movieSelected = null, groupSelected = null, detailMetadata = null, detailOrigin = null, episodeSeason = '', detailId = 0, seriesId = 0, loadingSeries = false;
  const posters = new Map();
  let previewsDisabled = false;
  const sending = new Set(), sent = new Set(), resolvedSelections = new Map();
  let seasonDownload = null, seasonNotice = '', episodeSearch = null;
  let movieAdded = null; // set while a movie request's search is showing: told once a movie download starts
  const current = () => container?.isConnected;
  // What a send carries about seeding. The saved choice is read again and applied by the host, so only an answer given here is sent.
  async function seedChoice() {
    const { seeding } = await api.downloadConfig();
    config.seeding = seeding;
    return typeof seeding === 'boolean' ? {} : askSeed();
  }
  function announce(value) { message = value = plainNotice(value); const node = container?.querySelector('#download-message'); if (node) node.textContent = value; }
  const roots = () => config[target]?.storage;
  const context = () => ({ target, label: labels[target], configured: !!config[target], sending, sent, upgrade: kind === 'movie' ? upgrade : null, qualityHeight, searching: loadingSeries, seasonDownload, seasonNotice, episodeSearch, storage: roots() });
  const addedMovie = movie => movie.torrents.some(item => sent.has(`${target}:${item.hash}`));
  const detailSource = () => open === 'movie' ? movieSelected : open === 'show' ? seriesSelected : open === 'discovery' ? groupSelected : null;
  const detailKind = () => open === 'discovery' ? groupSelected.kind : open;
  function resultButton(root, previous) {
    const selector = ['openMovie', 'openShow', 'openDiscovery', 'discoveryRetry', 'discoveryMore', 'searchAliases', 'resultsPage', 'seriesSource'].find(key => Object.hasOwn(previous.dataset, key));
    return selector ? [...root.querySelectorAll('button')].find(button => !button.disabled && button.dataset[selector] === previous.dataset[selector]) : null;
  }
  function drawDetail({ preserveDrafts = false } = {}) {
    if (!detailSource() || !detail) return;
    // A focused dropdown trigger stands for its select, which is what the redrawn markup will have.
    const focus = detail.contains(document.activeElement) ? document.activeElement : null;
    const active = focus?.matches('.dd-trigger') ? focus.closest('.dd').querySelector('select') : focus;
    const form = preserveDrafts && detail.querySelector('#series-filter-form');
    const filters = form ? { ...seriesFilters, ...Object.fromEntries(new FormData(form)) } : seriesFilters;
    const releaseFilters = open === 'discovery' && detail.open ? [...detail.querySelectorAll('[data-release-filter]')].map(input => [input.dataset.releaseFilter, input.value]) : [];
    const markup = open === 'movie' ? movieDetail(movieSelected, context()) : open === 'show' ? seriesDetail(seriesSelected, seriesData, filters, context()) : discoveryDetail(groupSelected, filters, episodeSearch, context());
    detail.innerHTML = `${markup}<p class="sr-only" data-detail-status role="status"></p>`;
    enhanceIn(detail);
    applyDetailPreview(); detail.setAttribute('aria-busy', String(loadingSeries));
    for (const [key, value] of releaseFilters) {
      const input = detail.querySelector(`[data-release-filter="${key}"]`);
      if (input && [...input.options].some(option => option.value === value)) input.value = value;
    }
    if (detail.querySelector('[data-release-filter]')) filterDiscovery();
    if (!detail.open) detail.showModal();
    else if (active) {
      const replacement = [...detail.querySelectorAll('button, input, select')].find(node => node.tagName === active.tagName &&
        (active.name ? node.name === active.name : active.id ? node.id === active.id : Object.keys(active.dataset).length ?
          Object.entries(active.dataset).every(([key, value]) => node.dataset[key] === value) : node.textContent === active.textContent));
      if (replacement && !replacement.disabled) replacement.focus({ preventScroll: true });
      else detail.querySelector('#series-filter-form [name="season"], [data-close-detail]')?.focus({ preventScroll: true });
    }
  }
  function applyDetailPreview() {
    if (detailMetadata) setDetailPreview(detail, detailMetadata, detailSource());
    const season = detail.querySelector('[data-preview-season]'); if (season) season.value = episodeSeason;
  }
  function resetDetail() {
    if (seasonDownload?.batch) sent.delete(`${target}:${seasonDownload.batch.id}`);
    seasonDownload = seriesData = episodeSearch = null; seasonNotice = ''; seriesFilters = noFilters();
    open = null; movieSelected = seriesSelected = groupSelected = null; detailMetadata = detailOrigin = null; episodeSeason = '';
    detailId++; seriesId++; loadingSeries = false;
  }
  function closeDetail() { if (detail?.open) detail.close(); }
  const announceDetail = value => { const status = detail?.querySelector('[data-detail-status]'); if (status) status.textContent = value; };
  async function loadDetailPreview(season) {
    if (!api.downloadPreview || previewsDisabled || !detailSource()) return;
    const request = ++detailId, source = detailSource();
    if (season !== undefined) announceDetail('Loading episode names…');
    try {
      const data = await api.downloadPreview({ detail: true, titles: [{ key: 'selected', ...previewTitle(source, detailKind()), ...(season !== undefined ? { season } : {}) }] });
      if (request !== detailId || !detail?.open || detailSource() !== source) return;
      if (data.enabled === false) previewsDisabled = true;
      const metadata = data.results?.[0]?.metadata;
      if (metadata) { detailMetadata = metadata; applyDetailPreview(); }
      if (season !== undefined) announceDetail(metadata?.episodes?.[season] ? 'Episode names loaded.' : 'Episode names are unavailable.');
    } catch { if (request === detailId && detail?.open) announceDetail('TMDB details are unavailable.'); }
  }
  function hydratePosters() {
    const byKey = new Map(), needed = [];
    for (const card of container.querySelectorAll('[data-open-movie], [data-open-show], [data-open-discovery]')) {
      const { openMovie, openShow, openDiscovery } = card.dataset;
      const source = openMovie ? results?.movies.find(movie => String(movie.id) === openMovie) : openShow ? seriesShows?.find(show => String(show.id) === openShow) : groups.find(group => group.key === openDiscovery);
      if (!source) continue;
      if (source.poster) { setCardPreview(card, source); continue; }
      if (!api.downloadPreview || previewsDisabled) continue;
      const title = previewTitle(source, openMovie ? 'movie' : openShow ? 'show' : source.kind), key = JSON.stringify(title);
      if (!byKey.has(key)) {
        byKey.set(key, []);
        if (!posters.has(key)) needed.push({ title, key });
      }
      byKey.get(key).push(card);
    }
    for (let offset = 0; offset < needed.length; offset += posterBatch) {
      const batch = needed.slice(offset, offset + posterBatch);
      const response = api.downloadPreview({ titles: batch.map(({ title }, index) => ({ ...title, key: String(index) })) })
        .then(result => { if (result.enabled === false) previewsDisabled = true; return result.results || []; }).catch(() => []);
      for (const [index, { key }] of batch.entries()) {
        if (posters.size >= 300) posters.delete(posters.keys().next().value);
        const pending = response.then(rows => rows.find(row => row.key === String(index))?.metadata || null);
        posters.set(key, pending);
        void pending.then(metadata => { if (!metadata && posters.get(key) === pending) posters.delete(key); });
      }
    }
    for (const [key, cards] of byKey) void posters.get(key)?.then(metadata => {
      if (metadata) for (const card of cards) if (current() && container.contains(card)) setCardPreview(card, metadata);
    });
  }
  function drawDiscovery() {
    const node = container.querySelector('#discovery-results'), state = catalogs[kind];
    if (!node) return;
    const standalone = state.mode === 'browse' || kind === 'anime';
    const knownHashes = !standalone && kind === 'movie' ? results?.movies.flatMap(movie => movie.torrents.map(release => release.hash)) : undefined;
    groups = groupReleases(state.response?.results || [], knownHashes);
    const warnings = [...(state.response?.warnings || []), state.error].filter(Boolean);
    const heading = state.mode === 'browse' ? 'Browse titles' : kind === 'anime' ? 'Anime releases' : 'Additional releases';
    const show = standalone || groups.length || warnings.length || state.pending || state.response?.prowlarrEnabled;
    const focused = node.contains(document.activeElement) ? document.activeElement : null;
    const anime = kind === 'anime' && state.mode === 'search';
    node.innerHTML = !show ? '' : `${anime ? '' : `<div class="discovery-heading section-heading"><h3>${heading}</h3>${state.response ? `<span>${plural(groups.length, 'title')}</span>` : ''}</div>`}
      ${warnings.length ? `<p class="download-error" role="status">${esc(warnings.join(' '))} <button class="text-button" type="button" data-discovery-retry>Retry</button></p>` : ''}
      ${groups.length ? `<div class="grid">${groups.slice(0, state.limit).map(discoveryCard).join('')}</div>` : `<div class="empty-results">${anime && !state.pending && !state.response ? '<h2>Find an anime to watch.</h2><p>Search by title. If nothing turns up, try its Japanese or English name.</p>' : `<p>${state.pending ? 'Loading releases…' : state.response ? 'No matching releases from these sources.' : 'Search for a title or browse available titles.'}</p>`}</div>`}
      ${groups.length > state.limit ? '<button type="button" class="pill discovery-more" data-discovery-more>Show more titles</button>' : ''}
      ${kind === 'anime' && state.mode === 'search' && state.value && !previewsDisabled ? `<button type="button" class="text-button discovery-alias-retry" data-search-aliases ${state.pending ? 'disabled' : ''}>Try alternate titles</button>` : ''}`;
    node.setAttribute('aria-busy', String(state.pending)); paint(node); hydratePosters();
    if (focused) {
      (resultButton(node, focused) || node.querySelector('[data-open-discovery]') || container.querySelector('#torrent-query'))?.focus({ preventScroll: true });
    }
  }
  function drawResults() {
    const node = container.querySelector('#download-results');
    const focused = node.contains(document.activeElement) ? document.activeElement : null;
    container.querySelector('#download-browse').setAttribute('aria-pressed', String(catalogs[kind].mode === 'browse'));
    if (catalogs[kind].mode === 'browse' || kind === 'anime') {
      node.innerHTML = '';
    } else if (kind === 'show') {
      node.innerHTML = seriesShows === null ? '<div class="empty-results"><h2>Find your next series.</h2><p>Search for a show and choose a season to download.</p></div>' : seriesShows.length ? `<div class="grid">${seriesShows.map(showCard).join('')}</div><p class="series-credit dim">Metadata from TVmaze · summaries shortened · <button class="text-button" data-series-source="license">CC BY-SA 4.0</button></p>` : '<div class="empty-results"><h2>No series found.</h2><p>Try another title or spelling, or add a series magnet.</p></div>';
    } else {
      node.innerHTML = results ? (results.movies.length ? `<div class="grid">${results.movies.map(movie => movieCard(movie, addedMovie(movie))).join('')}</div>` : '<div class="empty-results"><h2>No movies found.</h2><p>Try another title or spelling.</p></div>') + `<div class="show-actions pager"><button class="pill" data-results-page="${results.page - 1}" ${results.page <= 1 || searching ? 'disabled' : ''}>Previous page</button><button class="pill" data-results-page="${results.page + 1}" ${results.page * 20 >= results.total || searching ? 'disabled' : ''}>Next page</button></div>` : `<div class="empty-results"><h2>Find your next movie.</h2><p>Search the catalog, choose a release, and send it to ${esc(labels[target])}.</p></div>`;
    }
    node.insertAdjacentHTML('beforeend', '<div id="discovery-results"></div>');
    node.setAttribute('aria-busy', String(searching)); paint(node); drawDiscovery();
    if (focused) (resultButton(node, focused) || node.querySelector('.card') || container.querySelector('#torrent-query'))?.focus({ preventScroll: true });
  }
  function drawList() {
    const section = container.querySelector('#download-activity'), node = container.querySelector('#download-transfers');
    const preparing = jobs.filter(job => !['ready', 'complete'].includes(job.phase));
    const transfers = listError && !listRetryable ? [] : list.filter(item => !preparing.some(job => job.hash === item.hash));
    const card = item => transferCard(item, jobs.find(job => job.hash === item.hash), seedLabel);
    const cards = config[target] ? preparing.map(jobCard).concat(transfers.filter(item => item.progress < 1).map(card)) : [];
    const done = config[target] ? transfers.filter(item => item.progress >= 1).map(card) : [];
    section.hidden = !cards.length && !done.length && !listError;
    node.innerHTML = cards.join('') + (listError ? `<p class="${listRetryable ? 'note' : 'download-error'}" role="status">${listRetryable ? RECONNECTING : esc(listError)}</p>` : '');
    node.hidden = !node.innerHTML;
    // The poll redraws the list: the fold stays as the person left it, and so does keyboard focus on its summary.
    const fold = container.querySelector('#download-done'), focused = fold.contains(document.activeElement) && document.activeElement.matches('summary');
    fold.hidden = !done.length;
    fold.querySelector('span').textContent = done.length;
    fold.querySelector('.xfer-list').innerHTML = done.join('');
    if (focused) fold.querySelector('summary').focus({ preventScroll: true });
    paint(section);
  }
  function drawUpgrade() {
    const node = container?.querySelector('#download-upgrade-panel'); if (!node) return;
    node.innerHTML = upgrade && kind === 'movie' ? upgradePanel(upgrade) : '';
  }
  async function refreshEditions() {
    if (!upgrade) return;
    const id = upgrade.currentId, mount = mountId;
    try { const result = await api.downloadUpgrade(id); if (mount === mountId && current() && upgrade?.currentId === id && JSON.stringify(result) !== JSON.stringify(upgrade)) { upgrade = result; drawUpgrade(); } }
    catch (error) { if (mount === mountId && current()) announce(error.message); }
  }
  async function refresh(force = false) {
    if (!config[target] || !current() || refreshing) return;
    if (!force && Date.now() < nextRefreshAt) return;
    refreshing = true;
    const id = ++listId, destination = target, mount = mountId;
    try {
      const [response, preparation] = await Promise.all([api.downloadList(destination), api.downloadJobs(destination)]);
      if (id !== listId || destination !== target || mount !== mountId || !current()) return;
      list = response; jobs = preparation; listError = '';
      listRetryable = false; connectionFailures = 0; nextRefreshAt = 0;
    } catch (error) {
      if (id !== listId || destination !== target || mount !== mountId || !current()) return;
      listError = failure(error);
      listRetryable = temporaryError(error);
      if (listRetryable) {
        connectionFailures++;
        nextRefreshAt = Date.now() + reconnectDelay(connectionFailures);
      }
    } finally { if (id === listId && mount === mountId) refreshing = false; }
    drawList();
    if (upgrade && jobs.some(job => job.phase === 'complete' && job.sourceId === upgrade.sourceId)) await refreshEditions();
  }
  async function discover(value, aliases = []) {
    if (!api.downloadDiscover) return;
    const tab = kind, state = catalogs[tab], mount = mountId, id = ++state.id;
    const mode = value ? 'search' : 'browse', changedMode = state.mode !== mode;
    if (changedMode) state.response = null;
    Object.assign(state, { mode, value, aliases, pending: true, error: '', limit: posterBatch });
    const standalone = mode === 'browse' || tab === 'anime';
    if (standalone) announce(value ? 'Searching anime releases…' : 'Loading titles…');
    if (changedMode) drawResults(); else drawDiscovery();
    try {
      const response = await api.downloadDiscover({ kind: tab, ...(value ? { query: value } : {}), ...(aliases.length ? { aliases } : {}), ...(value && tab === 'movie' ? { additionalOnly: true } : {}) });
      if (mount !== mountId || tab !== kind || id !== state.id || !current()) return;
      state.response = response;
      if (standalone) announce(response.results.length ? `${plural(response.results.length, 'release')} found.` : 'No matching releases found.');
    } catch (error) {
      if (mount !== mountId || tab !== kind || id !== state.id || !current()) return;
      state.error = failure(error, 'Could not load releases.');
      if (standalone) announce('Could not load releases.');
    } finally {
      if (mount === mountId && tab === kind && id === state.id && current()) { state.pending = false; drawDiscovery(); }
    }
  }
  const alternateTitles = metadata => [...new Set([metadata?.originalTitle, metadata?.title, ...(metadata?.aliases || [])].filter(Boolean))];
  async function searchAlternates() {
    const state = catalogs.anime, value = state.value, mount = mountId, request = ++state.id;
    if (!value || !api.downloadPreview) return;
    state.pending = true; drawDiscovery(); announce('Looking up alternate anime titles…');
    let aliases = [], unavailable = false;
    try {
      const result = await api.downloadPreview({ detail: true, titles: [{ key: 'alternate-titles', kind: 'anime', title: value }] });
      unavailable = result.enabled === false;
      aliases = alternateTitles(result.results?.[0]?.metadata).filter(title => title.toLowerCase() !== value.toLowerCase());
    } catch { /* The original query can still be edited and submitted. */ }
    if (mount !== mountId || kind !== 'anime' || request !== state.id || !current()) return;
    if (unavailable) previewsDisabled = true;
    if (aliases.length) await discover(value, aliases);
    else { state.pending = false; drawDiscovery(); announce(unavailable ? 'TMDB title previews are unavailable.' : 'No alternate titles found. Try another spelling.'); }
  }
  async function searchSeries(value) {
    searching = true;
    const id = ++searchId, mount = mountId;
    announce('Searching series titles…'); drawResults();
    try {
      const response = await api.downloadSeriesSearch({ query: value });
      if (id !== searchId || mount !== mountId || !current()) return;
      seriesShows = response.shows; announce(`${seriesShows.length} series found. Choose the show to see releases.`);
    } catch (error) { if (id === searchId && mount === mountId && current()) announce(error.message); }
    finally { if (id === searchId && mount === mountId && current()) { searching = false; drawResults(); } }
  }
  async function loadSeries(page = 1) {
    if (page === 1) {
      if (!seriesFilters.episode) { seasonNotice = 'Enter an episode number to search.'; drawDetail(); return; }
      episodeSearch = { ...seriesFilters };
      seriesData = null;
      if (seasonDownload?.season !== Number(seriesFilters.season)) seasonDownload = null;
    }
    seasonNotice = '';
    if (!seriesSelected) { drawDetail(); return; }
    loadingSeries = true; const id = ++seriesId, mount = mountId;
    seasonNotice = 'Searching for episode releases…'; drawDetail();
    try {
      const response = await api.downloadSeriesReleases({ id: seriesSelected.id, page, ...episodeSearch });
      if (id !== seriesId || mount !== mountId || !current() || !detail?.open) return;
      seriesData = response; seasonNotice = '';
    } catch (error) { if (id === seriesId && mount === mountId && current() && detail?.open) seasonNotice = failure(error); }
    finally { if (id === seriesId && mount === mountId && current() && detail?.open) { loadingSeries = false; drawDetail({ preserveDrafts: true }); } }
  }
  async function loadSeason(page = 1, fromEpisode) {
    const { season, quality } = seriesFilters;
    const options = { season, quality, page, seasonDownload: true };
    if (open === 'discovery') {
      options.releaseSelections = groupSelected.releases.map(item => item.selectionId);
      options.aliases = alternateTitles(detailMetadata);
    } else {
      options.id = seriesSelected.id;
      if (fromEpisode) options.fromEpisode = fromEpisode;
    }
    if (page === 1) {
      seasonDownload = seriesData = episodeSearch = null;
    }
    loadingSeries = true;
    const id = ++seriesId, mount = mountId;
    seasonNotice = 'Finding matching season releases…'; drawDetail();
    const active = () => id === seriesId && mount === mountId && current() && detail?.open;
    try {
      const result = await api.downloadSeriesReleases(options);
      if (active()) { seasonDownload = result; seasonNotice = ''; }
    } catch (error) { if (active()) seasonNotice = failure(error); }
    finally { if (active()) { loadingSeries = false; drawDetail(); } }
  }
  async function search(page = 1, refresh = page === 1) {
    const input = container.querySelector('#torrent-query'), nextQuery = refresh ? input.value.trim() : searchText;
    if (!nextQuery) { input.focus(); return; }
    if (kind === 'anime') return discover(nextQuery);
    if (page === 1) void discover(nextQuery);
    if (kind === 'show') return searchSeries(nextQuery);
    query = input.value; searchText = nextQuery; searching = true;
    const id = ++searchId, mount = mountId;
    announce('Searching the movie catalog…'); drawResults();
    try {
      const response = await api.downloadSearch({ query: nextQuery, page, refresh });
      if (id !== searchId || mount !== mountId || !current()) return;
      results = response; announce(`${results.total} ${results.total === 1 ? 'movie' : 'movies'} found.`);
    } catch (error) {
      if (id !== searchId || mount !== mountId || !current()) return;
      announce(error.message);
    } finally {
      if (id === searchId) searching = false;
      if (id === searchId && mount === mountId && current()) drawResults();
    }
  }
  function draw() {
    const titleKind = kinds[kind][1], magnetKind = kind === 'anime' ? 'show' : kind, article = kind === 'anime' ? 'an' : 'a';
    const connected = !!config[target];
    const state = `<span class="dl-line"><span class="status-dot${connected ? '' : ' off'}"></span>${connected ? 'Ready' : 'Not connected'}</span>`;
    const head = pane ? '<h2 class="page-title">Downloads</h2>' : embedded ? '' : '<div><h1 class="page-title">Downloads</h1><p class="page-sub">Find movies, series, and anime.</p></div>';
    container.innerHTML = `<div class="page-head dl-status">${head}<div class="dl-head-actions">${hostOnly ? '' : `<div class="chip-row" role="group" aria-label="Download to">${Object.entries(labels).map(([id, label]) => `<button class="chip" data-destination="${id}" aria-pressed="${target === id}" aria-label="${label}${config[id] ? '' : ' — not configured'}">${label}</button>`).join('')}</div>`}${state}<button type="button" class="icon-button dl-icon" id="download-add-magnet" aria-label="Add a magnet" title="Add a magnet">${glyph('magnet')}</button><button type="button" class="icon-button dl-icon" id="open-download-settings" aria-label="Download settings" title="Download settings">${glyph('settings')}</button></div></div>
      ${loaded && !connected ? `<section class="download-connect" aria-labelledby="download-connect-title"><h2 id="download-connect-title">Connect a download client</h2><p class="muted">Downloads go to ${esc(labels[target])}. Connect it to add downloads; you can browse and search the catalog first.</p><button class="pill primary" type="button" data-connect>Connect download client</button></section>` : ''}<div id="download-upgrade-panel"></div>
      <div class="dl-layout"><div class="dl-main">
      <div class="dl-search-row"><form id="torrent-search-form" class="search-hero" role="search"><label for="torrent-query" class="sr-only">Search ${titleKind} torrents</label><div class="search-field">${icons.search}<input id="torrent-query" type="search" maxlength="200" placeholder="Search ${article} ${titleKind} title" value="${esc(kind === 'show' ? seriesQuery : kind === 'anime' ? animeQuery : query)}" required autocomplete="off"><button class="pill small" type="submit">Search</button></div></form>
      <div class="download-catalog-controls"><div class="segmented" role="group" aria-label="Media type">${Object.entries(kinds).map(([key, [label]]) => `<button type="button" class="segment" data-download-kind="${key}" aria-pressed="${kind === key}">${label}</button>`).join('')}</div><button type="button" class="pill" id="download-browse" aria-pressed="${catalogs[kind].mode === 'browse'}">Browse titles</button></div></div>
      <p id="download-message" role="status" aria-live="polite">${esc(message)}</p>
      <section class="section" aria-label="Results"><div id="download-results"></div></section>
</div>
      <section class="section dl-rail" id="download-activity" hidden><div class="section-heading"><h2>On ${labels[target]}</h2><button class="text-button" id="refresh-downloads">Refresh</button></div><div class="xfer-list" id="download-transfers" aria-live="off"></div><details class="download-done" id="download-done" hidden><summary>Done <span class="dim"></span></summary><div class="xfer-list"></div></details></section></div>
      <dialog id="download-magnet-dialog" class="match-dialog magnet-dialog" aria-labelledby="magnet-title"><div class="section-heading"><h2 id="magnet-title">Add a magnet</h2><button type="button" class="icon-button" data-close-magnet aria-label="Close">×</button></div><p class="muted magnet-lede">Paste a magnet link and say what it is. Matro files it in your library under this title.</p>
      <form id="download-magnet-form"><input type="hidden" name="kind" value="${magnetKind}">
      <label class="field">Magnet link<input name="magnet" class="mono" required maxlength="20000" placeholder="magnet:?xt=urn:btih:…" autocomplete="off"></label>
      <div class="segmented magnet-kind" role="group" aria-label="Type"><button type="button" class="segment" data-magnet-kind="movie" aria-pressed="${magnetKind === 'movie'}">Movie</button><button type="button" class="segment" data-magnet-kind="show" aria-pressed="${magnetKind === 'show'}">Series</button></div>
      <div class="magnet-fields"><label class="field magnet-title">Title<input name="title" required maxlength="200" autocomplete="off"></label><label class="field">Year<input name="year" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="Optional"></label><label class="field" data-magnet-season${magnetKind === 'show' ? '' : ' hidden'}>Season if unnamed<input name="season" type="number" min="0" max="99" value="1"${magnetKind === 'show' ? '' : ' disabled'}></label></div>
      <p class="set-status" data-magnet-error role="alert"></p>
      <div class="show-actions magnet-actions"><button type="button" class="pill" data-close-magnet>Cancel</button><button class="pill primary" ${!connected ? 'disabled' : ''}>Add download</button></div></form></dialog>`;
    drawResults(); drawList(); drawUpgrade();
  }
  function chooseTarget(id) { target = id; localStorage.setItem('download-destination', target); listId++; refreshing = false; list = []; jobs = []; listError = ''; listRetryable = false; nextRefreshAt = 0; connectionFailures = 0; draw(); void refresh(); }
  async function sendRelease(button) {
    const destination = target, { release: hash, selection: selectionId, seasonBatch: batchId, seasonPack } = button.dataset, mount = mountId;
    const key = `${destination}:${batchId || hash || selectionId}`, action = button.textContent;
    const source = detailSource();
    const report = value => {
      if (mount !== mountId || !current()) return;
      if ((batchId || seasonPack) && detailSource() === source) {
        seasonNotice = value;
        const status = detail.querySelector('[data-season-notice]');
        if (status) { status.textContent = value; status.hidden = false; }
      }
      announce(value);
    };
    const downloadKind = button.closest('.download-release').querySelector('[data-release-kind]')?.value;
    const upgradeId = kind === 'movie' && upgrade ? upgrade.currentId : undefined;
    if (sending.has(key) || sent.has(key)) return;
    sending.add(key); button.disabled = true; button.textContent = 'Sending…';
    try {
      const choice = await seedChoice(); if (!choice || mount !== mountId || !current()) return;
      const release = batchId ? { seasonDownloadId: batchId } : seasonPack ? { seasonPackId: seasonPack } : selectionId ? { selectionId, ...(downloadKind ? { downloadKind } : {}) } : { hash };
      const result = await api.downloadAdd({ target: destination, ...release, ...(upgradeId ? { upgradeId } : {}), ...choice }); sent.add(key);
      if (selectionId && !hash && result.hash) {
        const canonical = `${destination}:${result.hash}`;
        resolvedSelections.set(key, canonical); sent.add(canonical);
      }
      if (choice.rememberSeed) config.seeding = choice.seed;
      if (batchId) {
        for (const episodeHash of [...result.queued, ...result.duplicates]) sent.add(`${destination}:${episodeHash}`);
      }
      report(addMessage(result, labels[destination], { batch: !!batchId }));
      const movieSend = open === 'movie' || (open === 'discovery' && (downloadKind || groupSelected?.downloadKind) === 'movie');
      if (movieAdded && movieSend) { movieAdded(); movieAdded = null; }
    } catch (error) { report(failure(error)); }
    finally {
      sending.delete(key);
      if (button.isConnected) { button.disabled = sent.has(key); button.textContent = sent.has(key) ? (batchId ? 'Queued' : 'Added') : action; if (!button.disabled && detail?.open) button.focus(); }
      if (mount === mountId && current() && sent.has(key) && kind === 'movie') {
        for (const card of container.querySelectorAll('[data-open-movie]')) {
          const movie = results?.movies.find(item => String(item.id) === card.dataset.openMovie);
          if (movie && addedMovie(movie) && !card.querySelector('.status-badge')) card.querySelector('.cover').insertAdjacentHTML('beforeend', `<span class="status-badge" title="Added">${icons.check}</span>`);
        }
      }
    }
    if (mount === mountId && destination === target) await refresh();
  }
  async function click(event) {
    const button = event.target.closest('button'); if (!button || button.disabled) return;
    const data = button.dataset;
    if (data.removeDownload) {
      const destination = target, hash = data.removeDownload, mount = mountId;
      const name = list.find(item => item.hash === hash)?.name;
      const title = jobs.find(job => job.hash === hash)?.title || (name && releaseName(name).title) || 'This download';
      if (!await removeChoice(title) || mount !== mountId) return;
      button.disabled = true;
      try {
        await api.downloadRemove({ target: destination, hash });
        const canonical = `${destination}:${hash}`;
        sent.delete(canonical);
        for (const [selection, resolved] of resolvedSelections) if (resolved === canonical) {
          sent.delete(selection); resolvedSelections.delete(selection);
        }
        if (mount === mountId && destination === target && current()) {
          list = list.filter(item => item.hash !== hash); jobs = jobs.filter(job => job.hash !== hash);
          announce('Download removed. Files kept on disk.'); drawList(); drawResults();
          await refresh();
        }
      } catch (error) { if (mount === mountId && current()) announce(error.message); }
      finally { if (button.isConnected) button.disabled = false; }
      return;
    }
    if (data.downloadKind) {
      if (data.downloadKind !== kind) {
        catalogs[kind].id++; catalogs[kind].pending = false; searchId++; searching = false;
        kind = data.downloadKind; localStorage.setItem('download-kind', kind);
        announce(''); draw(); container.querySelector(`[data-download-kind="${kind}"]`).focus();
      }
      return;
    }
    if (button.id === 'download-browse') { searchId++; searching = false; await discover(''); return; }
    if (data.discoveryRetry !== undefined) { const state = catalogs[kind]; await discover(state.value, state.aliases); return; }
    if (data.discoveryMore !== undefined) {
      const state = catalogs[kind], next = groups[state.limit];
      state.limit += posterBatch; drawDiscovery();
      [...container.querySelectorAll('[data-open-discovery]')].find(card => card.dataset.openDiscovery === next?.key)?.focus();
      return;
    }
    if (data.searchAliases !== undefined) { await searchAlternates(); return; }
    if (data.previewAliases !== undefined) {
      const value = detailSource().title, aliases = alternateTitles(detailMetadata).filter(title => title.toLowerCase() !== value.toLowerCase());
      closeDetail(); animeQuery = value;
      const input = container.querySelector('#torrent-query'); input.value = value; input.focus();
      await discover(value, aliases); return;
    }
    if (data.destination) { if (data.destination !== target) chooseTarget(data.destination); return; }
    if (data.openMovie) {
      resetDetail(); movieSelected = results?.movies.find(movie => String(movie.id) === data.openMovie);
      if (movieSelected) { open = 'movie'; detailOrigin = button; drawDetail(); void loadDetailPreview(); }
      return;
    }
    if (data.openDiscovery) {
      resetDetail(); groupSelected = groups.find(group => group.key === data.openDiscovery);
      if (groupSelected) {
        open = 'discovery'; detailOrigin = button;
        if (groupSelected.downloadKind === 'show') {
          const firstSeason = groupSelected.releases.filter(item => item.season > 0).sort((a, b) => a.season - b.season)[0]?.season;
          if (firstSeason) seriesFilters.season = String(firstSeason);
          void loadSeason();
        } else drawDetail();
        void loadDetailPreview();
      }
      return;
    }
    if (data.openShow) {
      const show = seriesShows?.find(item => String(item.id) === data.openShow);
      if (!show) return;
      resetDetail(); seriesSelected = show; seriesData = null; seriesFilters = noFilters(); open = 'show'; detailOrigin = button;
      if (requestedSeries?.title.toLowerCase() === show.title.toLowerCase()) seriesFilters.season = requestedSeries.season;
      if (show.indexed) void loadSeason(); else drawDetail();
      void loadDetailPreview(); return;
    }
    if (data.closeDetail !== undefined) { closeDetail(); return; }
    if (data.seriesSource) { try { await api.downloadSeriesSource(data.seriesSource); } catch (error) { announce(error.message); } return; }
    if (data.seriesQuality !== undefined) {
      const form = detail.querySelector('#series-filter-form');
      if (!form.reportValidity()) return;
      seriesFilters = { ...Object.fromEntries(new FormData(form)), quality: data.seriesQuality };
      if (episodeSearch && episodeSearch.episode === seriesFilters.episode) await loadSeries(); else await loadSeason();
      return;
    }
    if (button.id === 'season-from-episode' && episodeSearch) {
      seriesFilters = { ...episodeSearch };
      await loadSeason(1, episodeSearch.episode);
      return;
    }
    if (button.id === 'season-more' && seasonDownload?.nextPage) { await loadSeason(seasonDownload.nextPage, seasonDownload.from); return; }
    if (button.id === 'series-more' && seriesData?.nextPage) { await loadSeries(seriesData.nextPage); return; }
    if (button.id === 'open-download-settings' || button.dataset.connect !== undefined) { settings.open(target); return; }
    if (button.id === 'download-add-magnet') { container.querySelector('#download-magnet-dialog').showModal(); return; }
    if (button.dataset.closeMagnet !== undefined) { button.closest('dialog').close(); return; }
    if (data.magnetKind) {
      const dialog = button.closest('dialog'), series = data.magnetKind === 'show', season = dialog.querySelector('[data-magnet-season]');
      dialog.querySelector('[name="kind"]').value = data.magnetKind;
      dialog.querySelectorAll('[data-magnet-kind]').forEach(node => node.setAttribute('aria-pressed', String(node === button)));
      season.hidden = !series; season.querySelector('input').disabled = !series;
      return;
    }
    if (button.id === 'refresh-downloads') { button.disabled = true; await refresh(true); if (button.isConnected) button.disabled = false; return; }
    if (button.id === 'close-upgrade') {
      upgrade = null; results = null; query = searchText = ''; searchId++; searching = false;
      const state = catalogs.movie; state.id++;
      Object.assign(state, { mode: 'search', value: '', response: null, pending: false, error: '', aliases: [] });
      draw(); container.querySelector('#torrent-query').focus(); return;
    }
    if (button.id === 'refresh-editions') { await refreshEditions(); return; }
    if (data.editionPlay) { play(data.editionPlay); return; }
    if (data.editionFavorite) {
      button.disabled = true;
      try { upgrade = await api.downloadFavorite({ sourceId: upgrade.sourceId, id: data.editionFavorite }); drawUpgrade(); announce('Favorite edition saved. Normal playback will use this edition.'); }
      catch (error) { announce(error.message); if (button.isConnected) button.disabled = false; }
      return;
    }
    if (data.retryJob) { try { await api.downloadRetry(data.retryJob); await refresh(); } catch (error) { announce(error.message); } return; }
    if (data.resultsPage) { await search(Number(data.resultsPage), false); return; }
    if (data.release || data.selection || data.seasonBatch) await sendRelease(button);
  }
  async function submit(event) {
    event.preventDefault();
    if (event.target.id === 'torrent-search-form') { await search(); return; }
    if (event.target.id === 'series-filter-form') {
      seriesFilters = { ...seriesFilters, ...Object.fromEntries(new FormData(event.target)) };
      if (event.submitter?.id === 'find-episode-download') await loadSeries(); else await loadSeason();
      return;
    }
    if (event.target.id === 'download-magnet-form') {
      const values = Object.fromEntries(new FormData(event.target)), destination = target, mount = mountId, button = event.target.querySelector('.pill.primary');
      // The dialog is modal, so a failure is said inside it rather than on the page behind.
      const error = event.target.querySelector('[data-magnet-error]'); error.textContent = '';
      button.disabled = true;
      try { const choice = await seedChoice(); if (!choice || mount !== mountId) return; await api.downloadAdd({ target: destination, ...values, ...choice }); if (choice.rememberSeed) config.seeding = choice.seed; if (current() && mount === mountId) { event.target.closest('dialog')?.close(); announce(MAGNET_ADDED); await refresh(); } }
      catch (failed) { if (current() && mount === mountId) { error.textContent = failed.message; announce(failed.message); } }
      finally { if (button.isConnected) button.disabled = false; }
    }
  }
  const remember = event => {
    if (event.target.id !== 'torrent-query') return;
    if (kind === 'show') seriesQuery = event.target.value;
    else if (kind === 'anime') animeQuery = event.target.value;
    else query = event.target.value;
  };
  function filterDiscovery() {
    const filters = [...detail.querySelectorAll('[data-release-filter]')];
    let visible = 0;
    for (const row of detail.querySelectorAll('.discovery-release')) {
      row.hidden = filters.some(filter => filter.value && row.dataset[filter.dataset.releaseFilter] !== filter.value);
      if (!row.hidden) visible++;
    }
    detail.querySelector('[data-filter-status]').textContent = `${plural(visible, 'matching release')}.`;
    detail.querySelector('[data-no-release-matches]').hidden = visible > 0;
  }
  const changeDetail = event => {
    if (event.target.matches('[data-release-filter]')) { filterDiscovery(); return; }
    if (!event.target.matches('[data-preview-season]')) return;
    episodeSeason = event.target.value;
    if (episodeSeason !== '') void loadDetailPreview(Number(episodeSeason));
    else if (detailMetadata) { detailId++; detailMetadata = { ...detailMetadata, episodes: undefined }; applyDetailPreview(); }
  };
  function prepareMovieSearch(title, searchKind = 'movie') {
    kind = searchKind; localStorage.setItem('download-kind', kind);
    Object.assign(catalogs[kind], { mode: 'search', value: '', response: null, pending: false, error: '', aliases: [] });
    // The box shows the query of the catalog being opened: a series fills the series one, and what an earlier series search left is dropped.
    if (searchKind === 'show') { seriesQuery = title; seriesShows = null; seriesSelected = null; seriesData = null; } else query = title;
    searchText = ''; results = null; message = ''; searchOnMount = true;
    if (current() && loaded) { searchOnMount = false; draw(); void search(); }
  }
  return {
    openMovieSearch(title, year, onAdded = null) {
      upgrade = null;
      requestedSeries = null;
      prepareMovieSearch(title);
      movieAdded = onAdded;
    },
    // A suggestion from What to watch: a film searches the movie catalog, a series the show catalog.
    openTitleSearch(title, year, series, season) {
      upgrade = null; movieAdded = null;
      requestedSeries = series && Number.isInteger(season) && season >= 0 && season <= 99 ? { title, season: String(season) } : null;
      prepareMovieSearch(title, series ? 'show' : 'movie');
    },
    async openUpgrade(id) {
      upgrade = await api.downloadUpgrade(id); movieAdded = null;
      requestedSeries = null;
      prepareMovieSearch(upgrade.title);
    },
    markup: () => '<div id="download-browser" aria-label="Movie, series, and anime downloads"></div>',
    async mount(node, { embedded: inside = false, pane: asPane = false } = {}) {
      this.unmount(); container = node; embedded = inside; pane = asPane; const mount = mountId;
      detail = document.createElement('dialog'); detail.id = 'download-detail'; detail.className = 'detail-dialog'; detail.setAttribute('aria-labelledby', 'download-detail-title'); document.body.append(detail);
      detail.addEventListener('close', () => {
        if (detail?.open) return;
        const origin = detailOrigin; resetDetail();
        if (origin && current() && document.activeElement === document.body) {
          (origin.isConnected ? origin : resultButton(container, origin) || container.querySelector('#torrent-query'))?.focus({ preventScroll: true });
        }
      });
      detail.addEventListener('click', event => { if (event.target === detail) closeDetail(); else void click(event); });
      detail.addEventListener('submit', submit);
      detail.addEventListener('change', changeDetail);
      detail.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.isComposing || !event.target.matches('#series-filter-form [name="episode"]')) return;
        event.preventDefault();
        const search = detail.querySelector('#find-episode-download');
        if (!search.disabled) search.form.requestSubmit(search);
      });
      settings = createSettingsDialog({ hostOnly, labels, defaults, getConfig: () => config, configure: values => api.downloadConfigure(values), announce, saved: (next, destination) => { config = next; target = destination; localStorage.setItem('download-destination', target); list = []; jobs = []; listError = ''; listRetryable = false; nextRefreshAt = 0; connectionFailures = 0; if (current()) draw(); void refresh(); } });
      draw(); container.addEventListener('click', click); container.addEventListener('submit', submit); container.addEventListener('input', remember);
      try {
        const initialConfig = await api.downloadConfig();
        if (mount !== mountId || !current()) return;
        config = initialConfig;
        if (!loaded) { if (!config[target]) target = config.local ? 'local' : config.server ? 'server' : target; loaded = true; }
        draw();
        if (searchOnMount) { searchOnMount = false; void search(); }
        await refresh();
      } catch (error) { if (mount === mountId && current()) announce(error.message); }
      if (mount !== mountId || !current()) return;
      timer = setInterval(async () => { if (!current()) { clearInterval(timer); return; } if (!document.hidden && (!listError || listRetryable)) await refresh(); }, 5000);
    },
    unmount() {
      clearInterval(timer); mountId++; searchId++; listId++; searching = false; refreshing = false;
      catalogs[kind].id++; catalogs[kind].pending = false; resetDetail();
      document.querySelectorAll('.download-seed-dialog[open]').forEach(dialog => dialog.close());
      detail?.remove(); settings?.destroy(); detail = settings = null;
      if (container) { container.removeEventListener('click', click); container.removeEventListener('submit', submit); container.removeEventListener('input', remember); }
      container = null;
    }
  };
}
function plural(count, word, many = word + 's') { return `${count} ${count === 1 ? word : many}`; }
