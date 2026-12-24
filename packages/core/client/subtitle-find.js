// State of the "find subtitles" dialog, without any DOM.
const asFailure = error => ({ failure: { reason: null, message: error?.message || String(error), resetAt: null } });

/** `search` and `add` resolve to their answer or to { failure: { reason, message, resetAt } }. */
export function createSubtitleFinder({ search, add, changed }) {
  const state = { searching: false, results: null, searched: null, failure: null, adding: null, added: new Set() };
  let run = 0;
  async function find(query) {
    const mine = ++run;
    Object.assign(state, { searching: true, results: null, searched: null, failure: null });
    changed();
    const answer = await search(query).catch(asFailure);
    if (mine !== run) return; // A newer search was started, or the dialog is gone.
    state.searching = false;
    if (answer.failure) state.failure = answer.failure;
    else Object.assign(state, { results: answer.results, searched: answer.searched ?? null });
    changed();
  }
  /** Resolves to what was added, or null: one add at a time, and never the same result twice. */
  async function take(token) {
    if (state.adding || state.added.has(token)) return null;
    Object.assign(state, { adding: token, failure: null });
    changed();
    const answer = await add(token).catch(asFailure);
    state.adding = null;
    if (answer.failure) state.failure = answer.failure;
    else state.added.add(token);
    changed();
    return answer.failure ? null : answer;
  }
  return { state, find, take, close: () => { run++; } };
}

/** What a failure lets this person do. `head` owns the OpenSubtitles login; `signedIn` means it already works. */
export function failureOffers(reason, { head = false, signedIn = false } = {}) {
  const broken = reason === 'unreachable' || reason === 'key-refused';
  return {
    retry: broken || reason === 'search-again' || !reason,
    settings: head && broken,
    signIn: head && !signedIn && (reason === 'limit-reached' || reason === 'account-needed')
  };
}

export function noResultsText({ title, year, language, season, episode }, languageName) {
  const what = [`“${title}”`, season != null && `S${season} E${episode}`, year && `(${year})`].filter(Boolean).join(' ');
  return `No subtitles found for ${what} in ${languageName(language)}.`;
}
