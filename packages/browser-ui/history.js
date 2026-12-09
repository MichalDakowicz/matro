// In-app browser history: mirrors tab, collection, folder, title detail, player and settings state into real history
// entries so browser Back/Forward and mouse side buttons step cleanly through the app on both web and desktop.
const KEY = 'matroNav';

const same = (a, b) => !!a && !!b
  && a.tab === b.tab
  && a.collection === b.collection
  && a.folder === b.folder
  && a.detail === b.detail
  && a.player === b.player
  && a.settings === b.settings;

export function createHistory({ capture, apply, getScroll }) {
  let ready = false;
  let restoring = false;
  let queue = Promise.resolve();

  const entry = (scroll = getScroll()) => ({ [KEY]: 1, ...capture(), scroll });

  function init() {
    ready = true;
    history.replaceState(entry(), '');
  }

  function push(prevScroll) {
    if (!ready || restoring) return;
    const prev = history.state;
    const next = entry();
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

  function replace() {
    if (!ready || restoring) return;
    history.replaceState(entry(), '');
  }

  addEventListener('popstate', event => {
    const state = event.state;
    if (!ready || !state?.[KEY]) return;
    queue = queue.then(async () => {
      restoring = true;
      try { await apply(state); }
      finally { restoring = false; }
    }).catch(() => {});
  });

  return { init, push, replace };
}
