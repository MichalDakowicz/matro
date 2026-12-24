// In-app browser history: mirrors tab, collection, folder, search query, title detail, season, player and settings state
// (and the browse and search filters) into real history entries so browser Back/Forward and mouse side buttons step cleanly through the app.
const KEY = 'matroNav';
const SCROLL_DEBOUNCE_MS = 120;

const same = (a, b) => !!a && !!b
  && a.tab === b.tab
  && a.collection === b.collection
  && a.folder === b.folder
  && a.detail === b.detail
  && a.player === b.player
  && a.settings === b.settings
  && !!a.history === !!b.history
  && (a.watch || false) === (b.watch || false)
  && a.query === b.query
  && a.season === b.season
  && JSON.stringify(a.filters ?? null) === JSON.stringify(b.filters ?? null);

const baseState = () => ({
  [KEY]: 1, idx: 0, tab: 'home', collection: null, folder: null,
  detail: null, player: null, settings: false, history: false, watch: false, query: '', season: null, filters: null, scroll: 0
});

export function createHistory({ capture, apply, getScroll }) {
  let ready = false;
  let restoring = false;
  let scrollTimer = 0;
  // Who takes the next step back in place of the app: an open dialog.
  let claim = null;
  let queue = Promise.resolve();

  const currentIdx = () => (typeof history.state?.idx === 'number' ? history.state.idx : 0);
  const entry = (idx = currentIdx(), scroll = getScroll()) => ({ [KEY]: 1, idx, ...capture(), scroll });

  function cancelScrollSave() {
    if (!scrollTimer) return;
    clearTimeout(scrollTimer);
    scrollTimer = 0;
  }

  function withoutPush(fn) {
    const prev = restoring;
    restoring = true;
    try { return fn(); }
    finally { restoring = prev; }
  }

  function replace() {
    cancelScrollSave();
    if (!ready || restoring) return;
    history.replaceState({ ...entry(), ...(history.state?.dialog ? { dialog: true } : {}) }, '');
  }

  function noteScroll() {
    if (!ready || restoring) return;
    cancelScrollSave();
    scrollTimer = setTimeout(() => {
      scrollTimer = 0;
      if (!ready || restoring || !history.state?.[KEY]) return;
      const scroll = getScroll();
      if (history.state.scroll !== scroll) history.replaceState({ ...history.state, scroll }, '');
    }, SCROLL_DEBOUNCE_MS);
  }

  async function init(restoreSaved = true) {
    // A reload with a dialog open: its step shows nothing, so leave it before reading where we are.
    const dialog = !!history.state?.dialog;
    if (dialog) await new Promise(resolve => { addEventListener('popstate', resolve, { once: true }); history.back(); });
    ready = true;
    const saved = history.state;
    // A reload on the player leaves it: the title's details entry lies under it.
    if (restoreSaved && saved?.[KEY] && saved.player && saved.idx > 0) history.back();
    else if (dialog && saved?.[KEY]) {
      // The page under the dialog comes back whole, so Back from it still leads somewhere.
      try { await apply(saved, withoutPush); }
      finally { history.replaceState(entry(saved.idx ?? 0), ''); }
    } else if (restoreSaved && saved?.[KEY]) {
      // Restore library view (tab, collection, folder, query, scroll) on reload; never auto-restart playback or reopen transient overlays.
      const target = { ...saved, player: null, detail: null, settings: false, history: false, watch: false };
      try { await apply(target, withoutPush); }
      finally { history.replaceState(entry(saved.idx ?? 0), ''); }
    } else {
      history.replaceState(entry(0), '');
    }
  }

  function push(prevScroll, override) {
    cancelScrollSave();
    if (!ready || restoring) return;
    const prev = history.state;
    const next = { ...entry(prev?.[KEY] ? (prev.idx ?? 0) + 1 : 0), ...override };
    if (prev?.[KEY]) {
      if (same(prev, next)) return;
      const scroll = prevScroll !== undefined ? prevScroll : getScroll();
      history.replaceState({ ...prev, scroll }, '');
      history.pushState(next, '');
    } else {
      // A hash/foreign entry (e.g. from location.hash deep link): claim it as our state.
      history.replaceState(next, '');
    }
  }

  // When closing a layer whose own entry is at the top of history, step back instead of pushing a duplicate library entry.
  function backIf(predicate) {
    if (!ready || restoring) return false;
    const state = history.state;
    if (!state?.[KEY] || !(state.idx > 0) || !predicate(state)) return false;
    cancelScrollSave();
    history.back();
    return true;
  }

  // A dialog gets a step of its own, so Back closes only the dialog: the page under it is rewritten, not restored.
  // Call the result when the dialog has closed some other way; `then` runs once that step is gone.
  function dialogStep(close) {
    history.pushState({ ...history.state, dialog: true }, '');
    let gone = false;
    const taken = () => { gone = true; replace(); close(); };
    claim = taken;
    return then => {
      if (gone) return then?.();
      gone = true;
      claim = () => { replace(); then?.(); };
      history.back();
    };
  }

  const stateMatches = predicate => !!(ready && history.state?.[KEY] && predicate(history.state));

  addEventListener('popstate', event => {
    if (!ready) return;
    cancelScrollSave();
    if (claim) { const take = claim; claim = null; take(); return; }
    const state = event.state;
    if (!state?.[KEY]) {
      // Leave deep-link hashes to hashchange/openDeepLink; otherwise treat an unclaimed null entry as base state so Back is never a no-op.
      if (location.hash.startsWith('#/title/')) return;
      queue = queue.then(async () => {
        try { await apply(baseState(), withoutPush); }
        finally { history.replaceState(entry(0), ''); }
      }).catch(() => {});
      return;
    }
    queue = queue.then(async () => {
      // An apply that fails or answers `false` must not write what is on screen over the entry.
      if (await apply(state, withoutPush) !== false) history.replaceState(entry(), '');
    }).catch(() => {});
  });

  return { init, push, replace, backIf, dialogStep, stateMatches, noteScroll, withoutPush };
}
