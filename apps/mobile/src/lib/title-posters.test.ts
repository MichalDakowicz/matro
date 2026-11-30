import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeTitlePosters } from './title-posters.ts';

test('merges matching posters and ignores stale searches', () => {
  const titles = [{ title: 'One' }, { title: 'Two' }, { title: 'Three' }];
  const previews = [{ key: '0', metadata: { poster: '/one.jpg' } }, { key: '1', metadata: null }, { key: '8', metadata: { poster: '/other.jpg' } }];
  assert.deepEqual(mergeTitlePosters(titles, previews, 2, 2), [{ title: 'One', poster: '/one.jpg' }, titles[1], titles[2]]);
  assert.equal(mergeTitlePosters(titles, previews, 1, 2), titles);
});
