const path = require('node:path');

function watchDirectory(watch, dir, recursive, onChange, onError, onClose) {
  let closed = false;
  const handle = watch(dir, { persistent: false, recursive }, (...args) => {
    if (!closed) onChange(...args);
  });
  const close = () => {
    if (closed) return;
    closed = true;
    handle.close();
  };
  const lost = () => {
    if (closed) return;
    close();
    onClose();
  };
  handle.on('error', error => {
    if (closed) return;
    onError(error, dir);
    lost();
  });
  handle.on('close', lost);
  return close;
}

// Linux's recursive fs.watch walks synchronously, including inside its event
// callback. Attach each directory independently so faults stay in that branch.
function watchTree(root, { watch, readdir, onChange, onError, onClose }) {
  function attach(dir, onLost) {
    const children = new Map();
    let wanted = new Set();
    let closed = false, reading = false, again = false;
    const unwatch = watchDirectory(watch, dir, false, (event, name) => {
      if (closed || name?.toLowerCase() === '.matro-pending') return;
      onChange();
      if (event === 'rename' || !name || (wanted.has(name) && !children.has(name))) {
        // A directory may have been replaced by another at the same path.
        children.get(name)?.();
        children.delete(name);
        void refresh();
      }
    }, onError, lose);

    function close() {
      closed = true;
      unwatch();
      for (const stop of children.values()) stop();
      children.clear();
    }

    function lose() {
      close();
      onLost();
    }

    async function refresh() {
      if (reading) { again = true; return; }
      reading = true;
      do {
        again = false;
        let entries;
        try { entries = await readdir(dir, { withFileTypes: true }); }
        catch (error) {
          if (!closed) { onError(error, dir); lose(); }
          return;
        }
        if (closed) return;
        wanted = new Set(entries.filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => entry.name));
        for (const [name, stop] of children) if (!wanted.has(name)) {
          stop();
          children.delete(name);
        }
        for (const name of wanted) if (!children.has(name)) {
          const child = path.join(dir, name);
          try { children.set(name, attach(child, () => children.delete(name))); }
          catch (error) { onError(error, child); }
        }
      } while (again);
      reading = false;
    }

    void refresh();
    return close;
  }
  return attach(root, onClose);
}

module.exports = { watchDirectory, watchTree };
