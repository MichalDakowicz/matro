// The search page: heading, field, the Unwatched chip, recent searches and the results app.js builds from the library.
import { rememberQuery } from '../core/client/library-browse.js';

export function createSearch({ scope, esc, icon }) {
  const key = `matro.recent-searches:${scope}`;
  const read = () => {
    try { const list = JSON.parse(localStorage.getItem(key)); return Array.isArray(list) ? list.filter(entry => typeof entry === 'string') : []; }
    catch { return []; }
  };
  const write = list => { try { localStorage.setItem(key, JSON.stringify(list)); } catch { /* Recents only last for this visit. */ } };
  let unwatched = false;
  const remember = query => write(rememberQuery(read(), query));
  return {
    get unwatched() { return unwatched; },
    markup({ query, sections, files, total, fileCount }) {
      const active = !!query.trim() || unwatched;
      const recent = active ? [] : read();
      const summary = active ? `${total} ${total === 1 ? 'result' : 'results'} across ${fileCount} ${fileCount === 1 ? 'file' : 'files'}` : 'Search looks through titles, people and file names in your library.';
      return `<div class="search-hero"><h1 class="page-title">Search</h1><div class="search-field">${icon('search')}<input id="search" type="search" placeholder="Titles, people, file names" aria-label="Search library" autocomplete="off" value="${esc(query)}"><kbd>Ctrl K</kbd></div><div class="search-filters"><button class="chip" data-search-unwatched aria-pressed="${unwatched}">Unwatched</button></div><p class="search-summary" role="status">${summary}</p>${recent.length ? `<section class="search-recent" aria-labelledby="recent-title"><div class="section-heading"><h2 id="recent-title">Recent</h2><button class="text-button" data-search-clear aria-label="Clear recent searches">Clear</button></div>${recent.map(entry => `<button class="file-row" data-search-recent="${esc(entry)}" aria-label="Search for ${esc(entry)}">${icon('search')}<span>${esc(entry)}</span></button>`).join('')}</section>` : ''}</div>
    ${sections}${files}
    ${active && !total ? '<div class="empty-results"><p>Nothing in your library matches. Check the spelling, or try part of a title or file name.</p></div>' : ''}`;
    },
    // `search(query)` re-renders the page with that query; a search counts as used on Enter or once a result is opened.
    wire(page, { query, search }) {
      const input = page.querySelector('#search');
      input.addEventListener('input', () => { const caret = input.selectionStart; search(input.value); const next = document.querySelector('#search'); next.focus(); next.setSelectionRange(caret, caret); });
      input.addEventListener('keydown', event => { if (event.key === 'Enter') remember(input.value); });
      page.querySelectorAll('[data-detail], [data-play]').forEach(result => result.addEventListener('click', () => remember(query)));
      page.querySelector('[data-search-unwatched]').addEventListener('click', () => { unwatched = !unwatched; search(query); document.querySelector('[data-search-unwatched]').focus(); });
      page.querySelector('[data-search-clear]')?.addEventListener('click', () => { write([]); search(query); document.querySelector('#search').focus(); });
      page.querySelectorAll('[data-search-recent]').forEach(row => row.addEventListener('click', () => { remember(row.dataset.searchRecent); search(row.dataset.searchRecent); document.querySelector('#search').focus(); }));
    }
  };
}
