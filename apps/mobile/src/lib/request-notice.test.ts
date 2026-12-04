import test from 'node:test';
import assert from 'node:assert/strict';
import { requestNotice } from './request-notice.ts';

test('each answered request is announced once per session', () => {
  const told = new Set<number>();
  assert.equal(requestNotice(told, undefined), null);
  assert.equal(requestNotice(told, [{ id: 1, title: 'Dune', outcome: 'ready' }]), 'Dune is ready to watch.');
  assert.equal(requestNotice(told, [{ id: 1, title: 'Dune', outcome: 'ready' }]), null);
  assert.equal(requestNotice(told, [{ id: 1, title: 'Dune', outcome: 'ready' }, { id: 2, title: 'Heat', outcome: 'declined' }]), 'Heat was declined.');
  assert.equal(requestNotice(told, [{ id: 3, title: 'A', outcome: 'ready' }, { id: 4, title: 'B', outcome: 'ready' }]), '2 of your requests have an answer.');
});
