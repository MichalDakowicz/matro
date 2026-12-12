import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { groupLibrary, statusOf } from '../../../../packages/core/client/library.ts';
import type { Item, Library } from '../../../../packages/core/client/server.ts';

// A phone on Matro 0.9.4 sorts a show like movie editions and calls it done as soon as one file is. This runs that
// release's own client code (read from git objects) against the payload the server sends now.
const OLD = 'v0.9.4';
const repo = fileURLToPath(new URL('../../../../', import.meta.url));
const skip = (() => { try { execFileSync('git', ['cat-file', '-e', `${OLD}^{commit}`], { cwd: repo, stdio: 'ignore' }); return false; } catch { return `needs the git history of Matro ${OLD}`; } })();

const file = (id: string, episode: number, extra: Partial<Item> = {}): Item => ({ id, title: id, groupId: 'show', group: 'Show', kind: 'show', season: 1, episode, format: 'MKV', ...extra });
const payload: Library = {
  user: { id: 1, username: 'viewer', role: 'viewer' }, api: 3, features: ['episodeEditions', 'editionPrefs'], metadata: {}, preferences: {},
  items: [file('one', 1, { episodeEditionGroup: 'e1' }), file('one-x', 1, { episodeEditionGroup: 'e1', editionLabel: 'Extended' }), file('two', 2)],
  progress: { 'one-x': { position: 100, duration: 100, completed: true, updated: 5 } },
};

test('a 0.9.4 phone reads a show with episode editions as it reads any show', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matro-094-'));
  try {
    const tar = path.join(dir, 'client.tar');
    execFileSync('git', ['archive', '--format=tar', '-o', tar, OLD, 'packages/core/client'], { cwd: repo });
    execFileSync('tar', ['-xf', 'client.tar'], { cwd: dir });
    const old = await import(pathToFileURL(path.join(dir, 'packages/core/client/library.ts')).href);
    const [group] = old.groupLibrary(payload.items);
    assert.deepEqual(group.map((item: Item) => item.id), ['one', 'one-x', 'two'], 'every file stays listed in episode order');
    assert.equal(old.statusOf(payload, group), 'progress', 'one finished edition does not finish the show');
    // The current client reads the same payload by episode.
    assert.deepEqual(groupLibrary(payload.items, payload)[0].map(item => item.id), ['one-x', 'two'], 'the edition being watched stands in for its episode');
    assert.equal(statusOf(payload, groupLibrary(payload.items, payload)[0]), 'progress');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
