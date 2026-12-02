import test from 'node:test';
import assert from 'node:assert/strict';
import { scoresOf } from './mnemo.ts';
import { createRatingStore, scopeOf, unscope, type RatingEvent } from './rating-store.ts';

const scope = scopeOf('https://m.test', 7), other = scopeOf('https://m.test', 8);
const card = (fields: Record<string, number | null>, updated = 1) => ({ overall: null, story: null, acting: null, ending: null, enjoyment: null, ...fields, updated }) as never;
const defer = <T>() => { let resolve!: (value: T) => void, reject!: (error: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setImmediate(resolve));

/** A store whose requests wait until the test answers them. */
function rig() {
  const calls: { scope: string; key: string; body: Record<string, number | null>; done: ReturnType<typeof defer<{ rating: never }>> }[] = [];
  const store = createRatingStore((s, key, body) => { const done = defer<{ rating: never }>(); calls.push({ scope: s, key, body, done }); return done.promise; });
  const events: RatingEvent[] = []; store.subscribe(event => events.push(event));
  return { store, calls, events };
}

test('scopes keep the server and the account apart', () => {
  assert.deepEqual(unscope(scopeOf('https://m.test:8080', 3)), { base: 'https://m.test:8080', accountId: 3 });
  assert.notEqual(scopeOf('https://m.test', 1), scopeOf('https://m.test', 2));
});
test('an edit shows at once and only the changed field is sent', async () => {
  const { store, calls } = rig();
  const library = card({ overall: 4, story: 3 });
  store.change(scope, 'movie:603', 'acting', 4.3, 0, library);
  assert.deepEqual(scoresOf(store.read(scope, 'movie:603', library)), { overall: 4, story: 3, acting: 4.5, ending: 0, enjoyment: 0 });
  assert.deepEqual(calls[0].body, { acting: 4.5 }); // not the whole scorecard
  calls[0].done.resolve({ rating: card({ overall: 4, story: 3, acting: 4.5 }, 9) });
  await tick();
  assert.deepEqual(store.read(scope, 'movie:603'), card({ overall: 4, story: 3, acting: 4.5 }, 9));
});
test('edits made while a save is out wait, then go out together as one partial scorecard', async () => {
  const { store, calls } = rig();
  store.change(scope, 'movie:603', 'overall', 3);
  store.change(scope, 'movie:603', 'story', 2);
  store.change(scope, 'movie:603', 'ending', 5);
  assert.equal(calls.length, 1);                       // one request at a time per key
  assert.deepEqual(calls[0].body, { overall: 3 });
  calls[0].done.resolve({ rating: card({ overall: 3 }, 2) });
  await tick();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].body, { story: 2, ending: 5 }); // overall is not sent again
  calls[1].done.resolve({ rating: card({ overall: 3, story: 2, ending: 5 }, 3) });
  await tick();
  assert.equal(store.read(scope, 'movie:603')?.ending, 5);
});
test('a save that is out when the page closes is the only queue when it reopens', async () => {
  const { store, calls } = rig();
  store.change(scope, 'movie:603', 'overall', 3);                      // page 1: save out
  // page 1 closes: nothing to cancel, the store lives on. Page 2 opens with a stale library card and edits.
  store.change(scope, 'movie:603', 'story', 4, 0, undefined);
  assert.equal(calls.length, 1);                                         // no second queue
  assert.equal(store.read(scope, 'movie:603', card({}))?.overall, 3);    // page 2 still sees the first edit
  calls[0].done.resolve({ rating: card({ overall: 3 }, 2) });
  await tick();
  assert.deepEqual(calls[1].body, { story: 4 });                         // never a stale full scorecard
});
test('a debounced edit saves once after the wait and a later edit replaces the timer', async () => {
  const { store, calls } = rig();
  store.change(scope, 'movie:603', 'overall', 2, 20);
  store.change(scope, 'movie:603', 'overall', 3, 20);
  assert.equal(calls.length, 0);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body, { overall: 3 });
  calls[0].done.resolve({ rating: card({ overall: 3 }, 2) });
});
test('a failed save puts the stored scores back and says so; newer edits still go out', async () => {
  const { store, calls, events } = rig();
  const library = card({ overall: 4 });
  store.change(scope, 'movie:603', 'overall', 1, 0, library);
  store.change(scope, 'movie:603', 'story', 2.5);
  calls[0].done.reject(new Error('offline'));
  await tick();
  assert.equal(store.read(scope, 'movie:603')?.overall, 4);             // reverted
  assert.equal(store.read(scope, 'movie:603')?.story, 2.5);              // the newer edit is kept
  assert.ok(events.some(event => event.type === 'failed' && event.message === 'offline'));
  assert.deepEqual(calls[1].body, { story: 2.5 });
});
test('an answer asked for before a write finished is dropped even after the write settled', async () => {
  const { store, calls } = rig();
  const token = store.begin(scope, 'movie:603', card({ overall: 2 }, 1))!;       // GET goes out
  store.change(scope, 'movie:603', 'overall', 5);                                // edit + PUT
  calls[0].done.resolve({ rating: card({ overall: 5 }, 5) });
  await tick();                                                                  // the PUT is settled and nothing is pending
  assert.equal(store.receive(scope, 'movie:603', token, card({ overall: 2 }, 1)), false);
  assert.equal(store.read(scope, 'movie:603')?.overall, 5);
});
test('an answer is not taken while an edit is waiting or out, and a key with edits cannot start a read', async () => {
  const { store, calls } = rig();
  const token = store.begin(scope, 'movie:603')!;
  store.change(scope, 'movie:603', 'overall', 4, 50);
  assert.equal(store.begin(scope, 'movie:603'), null);
  assert.equal(store.receive(scope, 'movie:603', token, card({ overall: 1 })), false);
  void store.flush(scope, 'movie:603'); await tick();                           // the debounce is cut short
  assert.equal(calls.length, 1);
  calls[0].done.resolve({ rating: card({ overall: 4 }, 4) });
  await tick();
  assert.ok(store.begin(scope, 'movie:603'));
});
test('of two reads the later one wins whichever arrives first', () => {
  const { store } = rig();
  const first = store.begin(scope, 'tv:1399')!, second = store.begin(scope, 'tv:1399')!;
  assert.equal(store.receive(scope, 'tv:1399', second, card({ overall: 4 }, 4)), true);
  assert.equal(store.receive(scope, 'tv:1399', first, card({ overall: 2 }, 2)), false);
  assert.equal(store.read(scope, 'tv:1399')?.overall, 4);
});
test('a read with no rating clears the key', () => {
  const { store } = rig(); const events: RatingEvent[] = []; store.subscribe(event => events.push(event));
  const token = store.begin(scope, 'movie:1', card({ overall: 3 }))!;
  assert.equal(store.receive(scope, 'movie:1', token, null), true);
  assert.equal(store.read(scope, 'movie:1', card({ overall: 3 })), null);
  assert.deepEqual(events.at(-1), { type: 'settled', scope, key: 'movie:1', rating: null });
});
test('an idle key takes a newer library scorecard; a busy one or an older one is left alone', async () => {
  const { store, calls } = rig();
  store.begin(scope, 'movie:1', card({ overall: 2 }, 10));
  store.change(scope, 'movie:2', 'overall', 5);                                   // busy
  store.begin(scope, 'movie:3', card({ overall: 2 }, 10));
  store.adopt(scope, { 'movie:1': card({ overall: 4 }, 20), 'movie:2': card({ overall: 1 }, 20), 'movie:3': card({ overall: 1 }, 5) });
  assert.equal(store.read(scope, 'movie:1')?.overall, 4);
  assert.equal(store.read(scope, 'movie:2')?.overall, 5);
  assert.equal(store.read(scope, 'movie:3')?.overall, 2);
  // and the adopted value invalidates a read asked for earlier
  const token = store.begin(scope, 'movie:3', undefined)!;
  store.adopt(scope, { 'movie:3': card({ overall: 3 }, 30) });
  assert.equal(store.receive(scope, 'movie:3', token, card({ overall: 2 }, 10)), false);
  calls[0].done.resolve({ rating: card({ overall: 5 }, 21) });
});
test('another account or server never sees or adopts this one', () => {
  const { store } = rig();
  store.begin(scope, 'movie:1', card({ overall: 2 }, 1));
  store.adopt(other, { 'movie:1': card({ overall: 5 }, 99) });
  assert.equal(store.read(scope, 'movie:1')?.overall, 2);
  assert.equal(store.read(other, 'movie:1', undefined), null);
});
test('clearing forgets entries; a request still out cannot bring them back', async () => {
  const { store, calls } = rig();
  store.change(scope, 'movie:1', 'overall', 3);
  store.clear();
  calls[0].done.resolve({ rating: card({ overall: 3 }, 2) });
  await tick();
  assert.equal(store.read(scope, 'movie:1', undefined), null);
});
test('a show title never sends a category even if one was edited', async () => {
  const { store, calls } = rig();
  store.change(scope, 'tv:1399', 'story', 4);
  await tick();
  assert.equal(calls.length, 0);
  store.change(scope, 'tv:1399', 'overall', 4);
  assert.deepEqual(calls[0].body, { overall: 4 });
});
