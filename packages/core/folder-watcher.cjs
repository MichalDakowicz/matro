const fs = require('node:fs');

function watchFolders(onChange, { watch = fs.watch, stat = fs.promises.stat, delay = 750, retry = 30000 } = {}) {
  const watchers = new Map();
  function detach(entry) {
    clearTimeout(entry.debounce);
    const handle = entry.handle;
    entry.handle = null;
    handle?.close();
  }

  function changed(root, entry) {
    clearTimeout(entry.debounce);
    entry.debounce = setTimeout(() => {
      void Promise.resolve().then(() => onChange(root)).catch(() => {});
    }, delay).unref();
  }

  async function check(root, entry) {
    const info = await stat(root, { bigint: true }).catch(() => null);
    if (watchers.get(root) !== entry) return;

    // A watch can stay bound to the old directory after a root is moved or remounted.
    const identity = info?.isDirectory() ? `${info.dev}:${info.ino}` : null;
    if (identity !== entry.identity) detach(entry);
    entry.identity = identity;
    if (identity && !entry.handle) attach(root, entry);
    entry.checked = true;
    entry.checkTimer = setTimeout(() => void check(root, entry), retry).unref();
  }

  function attach(root, entry) {
    try {
      const handle = watch(root, { persistent: false, recursive: true }, (_event, file) => {
        if (entry.handle !== handle) return;
        if (String(file || '').split(/[\\/]/).some(name => name.toLowerCase() === '.matro-pending')) return;
        changed(root, entry);
      });
      entry.handle = handle;
      const lost = () => { if (entry.handle === handle) detach(entry); };
      handle.on('error', lost);
      handle.on('close', lost);
      if (entry.checked) changed(root, entry);
    } catch { detach(entry); }
  }

  function sync(roots) {
    const wanted = new Set(roots);
    for (const [root, entry] of watchers) if (!wanted.has(root)) {
      watchers.delete(root);
      clearTimeout(entry.checkTimer);
      detach(entry);
    }
    for (const root of wanted) if (!watchers.has(root)) {
      const entry = {};
      watchers.set(root, entry);
      void check(root, entry);
    }
  }
  return { sync, close: () => sync([]) };
}
module.exports = { watchFolders };
