const test = require('node:test'), assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { watchFolders } = require('../packages/core/folder-watcher.cjs');

const directory = ino => ({ dev: 1n, ino, isDirectory: () => true });
const flush = () => new Promise(resolve => setImmediate(resolve));
async function tick(t, ms) {
  t.mock.timers.tick(ms);
  await flush();
}
function fakeWatch() {
  const handles = [];
  const watch = (root, _options, listener) => {
    const handle = Object.assign(new EventEmitter(), { root, listener, closed: false, close() { this.closed = true; } });
    handles.push(handle);
    return handle;
  };
  return { watch, handles };
}

test('writes keep postponing the rescan, and pending downloads are ignored', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { watch, handles } = fakeWatch(), seen = [];
  const watcher = watchFolders(root => seen.push(root), { watch, stat: async () => directory(1n), delay: 20 });
  t.after(() => watcher.close());
  watcher.sync(['/media']);
  await flush();
  handles[0].listener('rename', '.matro-pending/Movie.mkv');
  handles[0].listener('change', 'Show/.MATRO-PENDING/a.mkv');
  await tick(t, 60);
  assert.deepEqual(seen, []);
  handles[0].listener('rename', 'Film.mkv');
  for (let i = 0; i < 10; i++) {
    await tick(t, 19);
    handles[0].listener('change', 'Film.mkv');
  }
  await tick(t, 19);
  assert.deepEqual(seen, []);
  await tick(t, 1);
  assert.deepEqual(seen, ['/media']);
});

test('removed folders stop watching and a failed watcher restarts and rescans', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { watch, handles } = fakeWatch(), seen = [];
  const watcher = watchFolders(root => seen.push(root), { watch, stat: async () => directory(1n), delay: 10, retry: 20 });
  t.after(() => watcher.close());
  watcher.sync(['/a', '/b']);
  await flush();
  handles[1].listener('change', 'Film.mkv');
  watcher.sync(['/a']);
  assert.equal(handles.find(h => h.root === '/b').closed, true);
  handles[0].emit('error', new Error('gone'));
  await tick(t, 20);
  await tick(t, 10);
  assert.equal(handles.filter(h => h.root === '/a').length, 2);
  assert.deepEqual(seen, ['/a']);
  watcher.close();
  assert.equal(handles.every(h => h.closed), true);
});

test('missing roots are retried and a silent root replacement reattaches the watcher', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { watch, handles } = fakeWatch(), seen = [];
  let info;
  const watcher = watchFolders(root => seen.push(root), {
    watch, stat: async () => { if (!info) throw new Error('missing'); return info; }, delay: 10, retry: 20
  });
  t.after(() => watcher.close());
  watcher.sync(['/media']);
  await flush();
  assert.equal(handles.length, 0);

  info = directory(1n);
  await tick(t, 20);
  await tick(t, 10);
  assert.deepEqual(seen, ['/media']);

  info = directory(2n);
  await tick(t, 10);
  assert.equal(handles[0].closed, true);
  assert.equal(handles.length, 2);
  await tick(t, 10);
  assert.deepEqual(seen, ['/media', '/media']);
  watcher.close();
  await tick(t, 30);
  assert.equal(handles.length, 2);
  assert.equal(handles[1].closed, true);
});
