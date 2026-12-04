import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequestTeller, requestNotice } from './request-notice.ts';

test('each answered request is announced once per session', () => {
  const told = new Set<number>();
  assert.equal(requestNotice(told, undefined), null);
  assert.equal(requestNotice(told, [{ id: 1, title: 'Dune', outcome: 'ready' }]), 'Dune is ready to watch.');
  assert.equal(requestNotice(told, [{ id: 1, title: 'Dune', outcome: 'ready' }]), null);
  assert.equal(requestNotice(told, [{ id: 1, title: 'Dune', outcome: 'ready' }, { id: 2, title: 'Heat', outcome: 'declined' }]), 'Heat was declined.');
  assert.equal(requestNotice(told, [{ id: 3, title: 'A', outcome: 'ready' }, { id: 4, title: 'B', outcome: 'ready' }]), '2 of your requests have an answer.');
});

test('told ids are kept per account across screens', async () => {
  const store = new Map<string, string>();
  const storage = { getItem: async (k: string) => store.get(k) ?? null, setItem: async (k: string, v: string) => { store.set(k, v); } };
  const updates = [{ id: 1, title: 'Dune', outcome: 'ready' as const }];
  const tell = createRequestTeller(storage, 'a');
  assert.deepEqual(await Promise.all([tell(updates), tell(updates)]), ['Dune is ready to watch.', null]);
  assert.equal(await createRequestTeller(storage, 'a')(updates), null, 'a remounted screen stays quiet');
  assert.equal(await createRequestTeller(storage, 'b')(updates), 'Dune is ready to watch.');
});
