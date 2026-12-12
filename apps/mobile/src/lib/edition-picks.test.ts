import test from 'node:test';
import assert from 'node:assert/strict';
import { createEditionPicks } from '../../../../packages/core/client/edition-picks.js';

test('failed edition picks roll back to the last acknowledged choice, never to a choice that failed', () => {
  const picks = createEditionPicks();
  const standard = picks.start('film', 'saved'), extended = picks.start('film', 'standard');
  assert.deepEqual(picks.settle('film', standard, undefined), { rollback: false, to: 'saved' }, 'a newer pick is waiting');
  assert.deepEqual(picks.settle('film', extended, undefined), { rollback: true, to: 'saved' }, 'both failed: back to what the server holds');
});

test('a failure followed by a success keeps the success, and a success then failure restores the success', () => {
  const picks = createEditionPicks();
  const a = picks.start('film', 'saved'), b = picks.start('film', 'a');
  picks.settle('film', a, undefined);
  assert.equal(picks.settle('film', b, 'b').rollback, false);
  const c = picks.start('film', 'b'), d = picks.start('film', 'c');
  picks.settle('film', c, 'c');
  assert.deepEqual(picks.settle('film', d, undefined), { rollback: true, to: 'c' });
});
