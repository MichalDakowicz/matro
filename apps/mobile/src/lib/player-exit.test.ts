import test from 'node:test';
import assert from 'node:assert/strict';
import { titleAfterPlayer } from './player-exit.ts';
import type { Item } from '../../../../packages/core/client/server.ts';

const episode: Item = { id: 'e2', title: 'Two', group: 'Show', groupId: 'show-1', kind: 'show', format: 'MKV' };

test('leaving an episode opens its series, and a file gone from the library opens nothing', () => {
  assert.equal(titleAfterPlayer([episode], episode), 'show-1');
  assert.equal(titleAfterPlayer([], episode), null);
});
