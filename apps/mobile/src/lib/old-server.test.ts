import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as client from '../../../../packages/core/client/server.ts';
import * as trackPreferences from '../../../../packages/core/client/track-preferences.js';
import { withChoice } from '../../../../packages/core/client/offline-rules.js';
import * as pendingWrites from './pending-writes.ts';

// Phones and the server update at different times. This runs the real Matro 0.7.12 server (main at 5db39c7, read
// from git objects) and drives the Android client code against it.
const OLD = '5db39c7';
const repo = fileURLToPath(new URL('../../../../', import.meta.url));
const require = createRequire(import.meta.url);
const git = (args: string[], env: NodeJS.ProcessEnv = process.env) => execFileSync('git', args, { cwd: repo, env, stdio: ['ignore', 'pipe', 'ignore'] });
const skip = (() => { try { git(['cat-file', '-e', `${OLD}^{commit}`]); return false; } catch { return `needs the git history of Matro 0.7.12 (${OLD})`; } })();

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'matro-0712-'));
const oldDir = path.join(root, 'old'), media = path.join(root, 'media'), data = path.join(root, 'data');

async function startOldServer() {
  // A private index keeps the checkout from touching this repository's index or worktrees.
  const env = { ...process.env, GIT_INDEX_FILE: path.join(root, 'index') };
  git(['read-tree', '--prefix=packages/core/', `${OLD}:packages/core`], env);
  fs.mkdirSync(oldDir);
  git(['checkout-index', '-a', `--prefix=${oldDir.replaceAll(path.sep, '/')}/`], env);
  const ffmpeg = require('ffmpeg-static');
  for (const name of ['Heat (1995)/Heat.1995.mp4', 'Alien (1979)/Alien.1979.mp4']) {
    fs.mkdirSync(path.dirname(path.join(media, name)), { recursive: true });
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', path.join(media, name)]);
  }
  const driver = path.join(root, 'driver.cjs');
  fs.writeFileSync(driver, `
const [oldDir, media, data] = process.argv.slice(2);
process.env.MATRO_DATA = data; process.env.MATRO_MEDIA = media;
const { createApp } = require(oldDir + '/packages/core/server');
(async () => {
  const { app, server, library } = createApp({ tmdb: { env: {} } });
  await app.createUser('head', 'password123', 'admin');
  await app.createUser('viewer', 'password123', 'viewer');
  await library.addFolder(media);
  server.listen(0, '127.0.0.1', () => console.log('port ' + server.address().port));
})().catch(error => { console.error(error); process.exit(1); });
`);
  const child = spawn(process.execPath, [driver, oldDir, media, data], { env: { ...process.env, NODE_PATH: path.join(repo, 'node_modules') }, stdio: ['ignore', 'pipe', 'inherit'] });
  const port = await new Promise<number>((resolve, reject) => {
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; const found = /port (\d+)/.exec(out); if (found) resolve(Number(found[1])); });
    child.once('exit', code => reject(new Error(`The 0.7.12 server exited with ${code}.`)));
  });
  return { base: `http://127.0.0.1:${port}`, stop: () => new Promise<void>(resolve => { child.once('exit', () => resolve()); child.kill(); }) };
}

// The mobile app's own lib/server.ts, with device storage replaced by memory.
function mobileServer() {
  const ts = require('typescript');
  const code = ts.transpileModule(fs.readFileSync(new URL('./server.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const remembered: Record<string, client.Progress> = {}, confirmed: Record<string, client.Progress>[] = [];
  const storage = {
    recoveryScope: (base: string, user: client.MatroUser) => `${base}:${user.id}`,
    migrateLegacyScope: async () => {}, rememberLibrary: async () => {},
    rememberProgress: async (_: string, __: unknown, progress: Record<string, client.Progress>) => { Object.assign(remembered, progress); },
    progressRecovery: { snapshot: async () => null, confirm: async (_: string, __: unknown, progress: Record<string, client.Progress>) => { confirmed.push(progress); } },
  };
  const modules: Record<string, unknown> = {
    '../../../../packages/core/client/server': client,
    '../../../../packages/core/client/track-preferences.js': trackPreferences,
    './storage': storage,
    './pending-writes': pendingWrites,
  };
  const context = { exports: {} as Record<string, any>, require: (name: string) => { assert.ok(modules[name], name); return modules[name]; } };
  vm.runInNewContext(code, context);
  return { ...context.exports, remembered, confirmed };
}

test('the Android client works against a Matro 0.7.12 server', { skip }, async t => {
  const server = await startOldServer();
  t.after(async () => { await server.stop(); fs.rmSync(root, { recursive: true, force: true }); });
  const { base } = server;
  let who = 'viewer';
  const tokens = new Map<string, string>();
  client.configureTokenStorage({ get: async key => tokens.get(who + key) ?? null, set: async (key, token) => { if (token) tokens.set(who + key, token); else tokens.delete(who + key); } });
  const mobile = mobileServer();

  const status = (await client.connect(base)).status;
  assert.equal(status.api, undefined);
  assert.equal(client.legacyServer(status), true);
  for (const name of ['head', 'viewer']) { who = name; await client.login(base, name, 'password123'); }

  who = 'viewer';
  let library = await mobile.library(base);
  const user = library.user, heat = library.items.find((item: client.Item) => item.title.startsWith('Heat'))!, alien = library.items.find((item: client.Item) => item.title.startsWith('Alien'))!;
  assert.ok(heat && alien, 'both titles are in the library');
  assert.equal(client.legacyServer(library), true);
  const reload = () => mobile.library(base, user.id);

  await t.test('plays directly and through a transcode', async () => {
    const info = await client.inspect(base, heat.id);
    assert.equal(info.directPlay, true);
    const headers = await client.mediaHeaders(base), session = 'phone-session';
    const direct = client.playbackPath(heat.id, info, { position: 0, session });
    assert.match(direct.path, /\/direct\?session=/);
    const bytes = await fetch(base + direct.path, { headers: { ...headers, range: 'bytes=0-99' } });
    assert.equal(bytes.status, 206);
    assert.equal((await bytes.arrayBuffer()).byteLength, 100);
    const transcode = client.playbackPath(heat.id, { ...info, directPlay: false }, { position: 1, session, audio: info.audio[0].index });
    assert.match(transcode.path, /\/transcode\?/);
    const abort = new AbortController(), stream = await fetch(base + transcode.path, { headers, signal: abort.signal });
    assert.equal(stream.status, 200);
    const first = await stream.body!.getReader().read();
    assert.ok(first.value && first.value.byteLength > 0, 'the transcode sends video');
    abort.abort();
    await client.playbackState(base, session, true);
    await client.stopPlayback(base, session);
  });

  await t.test('saves playback progress and treats it as confirmed', async () => {
    const entry = { position: 2, duration: 4, completed: false, updated: Date.now() };
    const saved = await mobile.saveProgress(base, heat.id, entry, user);
    assert.deepEqual(saved?.[heat.id], entry, 'an older server sends no merged entries back, so the sent checkpoint stands');
    assert.deepEqual(mobile.remembered[heat.id], entry);
    assert.equal((await reload()).progress[heat.id].position, 2);
  });

  await t.test('marks one title, then several, watched', async () => {
    const one = await client.changeProgress(base, user.id, heat.id, { completed: true });
    assert.equal(one.progress[heat.id].completed, true);
    await assert.rejects(client.changeProgressMany(base, user.id, [heat.id, alien.id], false), (error: client.ServerError) => error.status === 404,
      'the batch route does not exist on 0.7.12');
    const many = await client.changeProgressMany(base, user.id, [heat.id, alien.id, 'gone'], false, true);
    assert.equal(many.progress[heat.id].completed, false);
    assert.equal(many.progress[alien.id].completed, false);
    assert.equal(many.progress.gone, undefined, 'titles the server no longer has are skipped');
    await client.changeProgressMany(base, user.id, [heat.id, alien.id], true, true);
    library = await reload();
    assert.equal(library.progress[heat.id].completed, true);
    assert.equal(library.progress[alien.id].completed, true);
  });

  await t.test('changes the queue', async () => {
    await client.writeWatchState(base, user.id, { queueChange: { add: [alien.id], remove: [] } });
    assert.deepEqual((await reload()).queue, [], '0.7.12 ignores a queue change on its own');
    await mobile.updateWatchOptions(base, library, { queueChange: { add: [alien.id, heat.id], remove: [] }, queue: [alien.id, heat.id] });
    assert.deepEqual((await reload()).queue, [alien.id, heat.id]);
    await mobile.updateWatchOptions(base, library, { queueChange: { add: [], remove: [alien.id] }, queue: [heat.id] });
    assert.deepEqual((await reload()).queue, [heat.id]);
  });

  await t.test('changes preferences without wiping the others', async () => {
    await client.writeWatchState(base, user.id, { preferences: { autoplay: false, volume: 0.5, tracks: { heat: { delay: 1 } } } });
    library = await reload();
    await client.writeWatchState(base, user.id, { preferences: { trackDefaults: { audio: 'en' } } });
    assert.equal((await reload()).preferences.autoplay, undefined, '0.7.12 replaces preferences whole');
    await client.writeWatchState(base, user.id, { preferences: library.preferences });
    library = await reload();
    await mobile.updateWatchOptions(base, library, { preferences: { trackDefaults: { audio: 'en' } } });
    await mobile.updateWatchOptions(base, library, { preferences: { tracks: { heat: { size: 1.2 } } } });
    const { preferences } = await reload();
    assert.deepEqual(preferences, { autoplay: false, volume: 0.5, trackDefaults: { audio: 'en' }, tracks: { heat: { delay: 1, size: 1.2 } } });
  });

  await t.test('saves a title for offline playback', async () => {
    const route = `/api/items/${encodeURIComponent(heat.id)}/offline`;
    const prepared = await client.request(base, withChoice(route, { audio: null, burn: null, quality: 'original' }));
    assert.equal(prepared.state, 'ready');
    const file = await fetch(`${base}${route}/file?version=${prepared.version}`, { headers: await client.mediaHeaders(base) });
    assert.equal(file.status, 200);
    assert.equal((await file.arrayBuffer()).byteLength, prepared.size);
  });

  await t.test('requests a movie and the head account handles it', async () => {
    const { request } = await client.sendMovieRequest(base, { title: 'Arrival', year: '2016', kind: 'movie' });
    assert.ok((await client.movieRequests(base, false)).pending.some(row => row.id === request.id));
    who = 'head';
    const owner = await client.movieRequests(base, true);
    assert.equal(owner.tmdb, undefined, 'no title search on 0.7.12');
    assert.equal((await client.markMovieRequestHandled(base, request.id)).request.status, 'handled');
    who = 'viewer';
  });

  await t.test('features 0.7.12 lacks answer 404 and are hidden by the api level', async () => {
    for (const route of ['/api/remote/join', '/api/lists', '/api/follows']) {
      await assert.rejects(client.request(base, route, { method: 'POST', body: {} }), (error: client.ServerError) => error.status === 404, route);
    }
    assert.equal(library.lists, undefined);
    assert.equal(library.followed, undefined);
  });
});
