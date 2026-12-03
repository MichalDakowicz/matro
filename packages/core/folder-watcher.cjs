const fs = require('node:fs');
const { watchDirectory, watchTree } = require('./directory-watcher.cjs');

function watchFolders(onChange, {
  watch = fs.watch, stat = fs.promises.stat, readdir = fs.promises.readdir, platform = process.platform,
  delay = 750, maxDelay, retry = 30000, pollRoots = false, onError = () => {}
} = {}) {
  const watchers = new Map();
  function clearDebounce(entry) {
    clearTimeout(entry.debounce);
    clearTimeout(entry.deadline);
    entry.deadline = null;
  }

  function detach(entry) {
    clearDebounce(entry);
    entry.close?.();
    entry.close = null;
  }

  function changed(root, entry) {
    clearTimeout(entry.debounce);
    const flush = () => {
      clearDebounce(entry);
      void Promise.resolve().then(() => onChange(root)).catch(() => {});
    };
    entry.debounce = setTimeout(flush, delay).unref();
    if (maxDelay && !entry.deadline) entry.deadline = setTimeout(flush, maxDelay).unref();
  }

  function report(root, entry, error, dir = root) {
    const code = error.code || 'UNKNOWN';
    if ((dir !== root && code === 'ENOENT') || entry.reported.has(code)) return;
    entry.reported.add(code);
    onError(root, dir, code, error);
  }

  function scheduleCheck(root, entry) {
    clearTimeout(entry.checkTimer);
    entry.checkTimer = setTimeout(() => void check(root, entry), retry).unref();
  }

  async function check(root, entry) {
    if (pollRoots) {
      let info, failure;
      try { info = await stat(root, { bigint: true }); } catch (error) { failure = error; }
      if (watchers.get(root) !== entry) return;
      if (failure) report(root, entry, failure);
      // The old handle can survive a move or a remount.
      const identity = info?.isDirectory() ? `${info.dev}:${info.ino}:${info.birthtimeNs}` : null;
      if (identity !== entry.identity) detach(entry);
      entry.identity = identity;
    }
    if ((!pollRoots || entry.identity) && !entry.close) attach(root, entry);
    entry.checked = true;
    if (pollRoots || !entry.close) scheduleCheck(root, entry);
  }

  function attach(root, entry) {
    const onClose = () => {
      detach(entry);
      if (!pollRoots) scheduleCheck(root, entry);
    };
    const onError = (error, dir) => report(root, entry, error, dir);
    try {
      entry.close = platform === 'linux'
        ? watchTree(root, { watch, readdir, onChange: () => changed(root, entry), onError, onClose })
        : watchDirectory(watch, root, true, (_event, file) => {
          if (String(file || '').split(/[\\/]/).some(name => name.toLowerCase() === '.matro-pending')) return;
          changed(root, entry);
        }, onError, onClose);
      if (entry.checked) changed(root, entry);
    } catch (error) { onError(error, root); }
  }

  function sync(roots) {
    const wanted = new Set(roots);
    for (const [root, entry] of watchers) if (!wanted.has(root)) {
      watchers.delete(root);
      clearTimeout(entry.checkTimer);
      detach(entry);
    }
    for (const root of wanted) if (!watchers.has(root)) {
      const entry = { reported: new Set() };
      watchers.set(root, entry);
      void check(root, entry);
    }
  }
  return { sync, close: () => sync([]) };
}
module.exports = { watchFolders };
