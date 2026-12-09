// The search page: centred hero, the browse filters in one row under it, then the results app.js builds from the library.
export function createSearch({ esc, icon }) {
  return {
    markup({ query, toolbar, results, files, total, fileCount, filtered }) {
      const words = query.trim();
      const summary = words || filtered ? `${total} ${total === 1 ? 'result' : 'results'} across ${fileCount} files` : 'Searching your whole library — titles, people and file names';
      return `<div class="search-hero"><label for="search">Search movies, shows, people and file names</label><div class="search-field">${icon('search')}<input id="search" type="search" placeholder="Titles, people, file names" aria-label="Search library" autocomplete="off" value="${esc(query)}"><kbd>Ctrl K</kbd></div><p class="search-summary">${summary}</p></div>
    ${toolbar}${results}${files}
    ${filtered && !total ? `<div class="empty-results"><h2>No matches.</h2><p>${words ? 'Check the spelling, or search by part of a file name.' : 'Nothing in your library fits these filters.'}</p></div>` : ''}`;
    },
    // `search(query)` redraws the results while leaving the field mounted. Safe to call after each redraw.
    wire(page, { search }) {
      const input = page.querySelector('#search');
      if (!input || input.dataset.wired) return;
      input.dataset.wired = '1';
      input.addEventListener('input', () => search(input.value));
    }
  };
}
