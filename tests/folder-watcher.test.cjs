const test = require('node:test'), assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { watchFolders } = require('../packages/core/folder-watcher.cjs');

const directory = birthtimeNs => ({ dev: 1n, ino: 1n, birthtimeNs, isDirectory: () => true });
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
  const watcher = watchFolders(root => seen.push(root), { watch, platform: 'win32', delay: 20 });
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
  const stat = t.mock.fn(async () => directory(1n));
  const watcher = watchFolders(root => seen.push(root), { watch, platform: 'win32', stat, delay: 10, retry: 20 });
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
  await tick(t, 100);
  assert.equal(stat.mock.callCount(), 0, 'desktop should avoid polling a healthy root');
  watcher.close();
  assert.equal(handles.every(h => h.closed), true);
});

test('missing roots are retried and a silent root replacement reattaches the watcher', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { watch, handles } = fakeWatch(), seen = [];
  let info;
  const watcher = watchFolders(root => seen.push(root), {
    watch, platform: 'win32', pollRoots: true,
    stat: async () => { if (!info) throw new Error('missing'); return info; }, delay: 10, retry: 20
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

test('a continuing burst is released at the postponement limit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { watch, handles } = fakeWatch(), seen = [];
  const watcher = watchFolders(root => seen.push(root), { watch, platform: 'win32', delay: 15, maxDelay: 50 });
  t.after(() => watcher.close());
  watcher.sync(['/media']);
  const change = () => handles[0].listener('change', 'Copy.mkv');
  change();
  for (let i = 0; i < 4; i++) {
    await tick(t, 10);
    change();
  }
  assert.deepEqual(seen, []);
  await tick(t, 10);
  assert.deepEqual(seen, ['/media']);
  change();
  await tick(t, 15);
  assert.deepEqual(seen, ['/media', '/media']);
});

test('Linux watcher failures stay in the affected branch and are reported once per code', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fake = fakeWatch(), seen = [], errors = [];
  const root = path.resolve('media'), sibling = path.join(root, 'sibling');
  let names = ['sibling', '.matro-pending', '.hidden'];
  const watcher = watchFolders(value => seen.push(value), {
    platform: 'linux', delay: 10,
    watch(dir, options, listener) {
      assert.equal(options.recursive, false);
      if (dir === path.join(root, 'full')) throw Object.assign(new Error('watch limit'), { code: 'ENOSPC' });
      return fake.watch(dir, options, listener);
    },
    readdir: async dir => dir === root ? names.map(name => ({ name, isDirectory: () => true })) : [],
    onError: (root, dir, code) => errors.push([root, dir, code])
  });
  t.after(() => watcher.close());
  watcher.sync([root]);
  await flush();
  const [parent, child] = fake.handles;
  assert.deepEqual(fake.handles.map(handle => handle.root), [root, sibling]);

  names.push('full');
  parent.listener('rename', 'full');
  await flush();
  parent.listener('rename', 'another');
  await tick(t, 10);
  assert.deepEqual(errors, [[root, path.join(root, 'full'), 'ENOSPC']]);
  assert.equal(parent.closed, false);
  child.listener('change', '.Movie.mkv');
  await tick(t, 10);
  assert.deepEqual(seen, [root, root]);

  names = [];
  parent.listener('rename', 'sibling');
  await flush();
  assert.equal(child.closed, true);
});

test('a new mode-000 Linux directory leaves its sibling watched', {
  skip: process.platform !== 'linux' || process.getuid() === 0,
  timeout: 5000
}, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-watch-'));
  const sibling = path.join(root, 'sibling'), blocked = path.join(root, 'blocked');
  const events = new EventEmitter(), nativeWatch = require('node:fs').watch;
  const watcher = watchFolders(() => events.emit('change'), {
    delay: 20,
    watch(dir, options, listener) {
      const handle = nativeWatch(dir, options, listener);
      events.emit('attached', dir);
      return handle;
    },
    onError: (_root, dir, code) => events.emit('failure', dir, code)
  });
  t.after(async () => {
    watcher.close();
    await fs.chmod(blocked, 0o700).catch(() => {});
    await fs.rm(root, { force: true, recursive: true });
  });
  await fs.mkdir(sibling);
  const sawSibling = new Promise(resolve => events.on('attached', dir => { if (dir === sibling) resolve(); }));
  watcher.sync([root]);
  await sawSibling;
  const failure = once(events, 'failure'), changed = once(events, 'change');
  await fs.mkdir(blocked, { mode: 0 });
  assert.deepEqual(await failure, [blocked, 'EACCES']);
  await changed;

  const siblingChange = once(events, 'change');
  await fs.writeFile(path.join(sibling, 'Movie.mkv'), 'movie');
  await siblingChange;
});
