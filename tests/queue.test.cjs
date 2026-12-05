const test = require('node:test');
const assert = require('node:assert/strict');
const { autoplayHint, clearQueue, clearWatched, nextInQueue, playQueue, previousInQueue, queueCounts, queueKicker, queueMeta, queueRun, queueToast, splitQueue, queueItems, createQueueUndo, undoQueueChange } = require('../packages/core/client/queue.js');
const { episodeState, markSeasonLabel, markShowLabel, resumeLabel, saveFromLabel, saveLabel, savePace, saveSeasonLabel, seasonChip, stoppedAt } = require('../packages/core/client/title-text.js');
const { productionFacts, starring } = require('../packages/core/client/title-facts.js');

const ep = (id, show, n) => ({ id, title: id, kind: 'show', groupId: show, group: show, season: 1, episode: n });
const movie = id => ({ id, title: id, kind: 'movie', group: id });
const ids = list => list.map(i => i?.id);

test('after an episode the same show comes first, then the first unwatched other item', () => {
  const a1 = ep('a1', 'a', 1), a2 = ep('a2', 'a', 2), m = movie('m'), b1 = ep('b1', 'b', 1), queue = [a1, m, a2, b1];
  const seen = new Set(['a1']), done = i => seen.has(i.id);
  assert.equal(nextInQueue(queue, a1, done).id, 'a2');
  seen.add('a2'); assert.equal(nextInQueue(queue, a2, done).id, 'm');
  seen.add('m'); assert.equal(nextInQueue(queue, m, done).id, 'b1');
  seen.add('b1'); assert.equal(nextInQueue(queue, b1, done), undefined);
  assert.equal(nextInQueue(queue, movie('gone')), undefined);
});

test('a movie between two shows is not skipped and nothing is left when all is watched', () => {
  const a1 = ep('a1', 'a', 1), a2 = ep('a2', 'a', 2), m = movie('m'), b1 = ep('b1', 'b', 1), queue = [a1, a2, m, b1];
  assert.equal(nextInQueue(queue, a2, i => i.id === 'a1' || i.id === 'a2').id, 'm');
  assert.equal(nextInQueue([b1, m, a1], a1, i => i.id !== 'm').id, 'm');
  assert.equal(nextInQueue(queue, m, () => true), undefined);
});

test('runs and previous follow the queue', () => {
  const a1 = ep('a1', 'a', 1), a2 = ep('a2', 'a', 2), m = movie('m'), b1 = ep('b1', 'b', 1), queue = [a1, m, a2, b1];
  assert.deepEqual(ids(queueRun(queue, a1)), ['a1', 'a2']);
  assert.equal(previousInQueue(queue, a2).id, 'a1');
  assert.equal(previousInQueue(queue, a1), undefined);
  assert.equal(previousInQueue(queue, b1), undefined);
  assert.equal(previousInQueue(queue, m).id, 'a1');
});

test('playing an episode runs its show first and keeps the rest of the queue', () => {
  const group = [ep('a1', 'a', 1), ep('a2', 'a', 2)], m = movie('m'), b1 = ep('b1', 'b', 1);
  assert.deepEqual(ids(playQueue([m, group[1], b1], group[0], group)), ['a1', 'a2', 'm', 'b1']);
  assert.deepEqual(ids(playQueue([], group[1], group)), ['a1', 'a2']);
  assert.deepEqual(ids(playQueue([m], group[0], undefined)), ['a1', 'm']);
});

test('playing from the queue keeps its order and a movie that is not queued is appended', () => {
  const a = movie('a'), b = movie('b');
  assert.deepEqual(ids(playQueue([a, b], b)), ['a', 'b']);
  assert.deepEqual(ids(playQueue([a], b)), ['a', 'b']);
});

test('counts leave out what is watched and what is playing', () => {
  const queue = ['x', 'y', 'z'].map(movie), done = i => i.id === 'y';
  assert.deepEqual(queueCounts(queue, done), { toGo: 2, total: 3 });
  assert.deepEqual(queueCounts(queue, done, 'x'), { toGo: 1, total: 3 });
  assert.equal(queueMeta({ toGo: 2, total: 3 }), '2 to go · 3 in queue');
  assert.equal(queueMeta({ toGo: 0, total: 0 }), 'Nothing waiting');
  const { hero, rest } = splitQueue(queue, done);
  assert.equal(hero.id, 'x'); assert.deepEqual(ids(rest), ['y', 'z']);
  assert.equal(splitQueue(queue, () => true).hero, undefined);
});

test('clearing keeps the playing item; clear watched keeps the unwatched', () => {
  const queue = ['x', 'y', 'z'].map(movie);
  assert.deepEqual(ids(clearQueue(queue, queue[1])), ['y']);
  assert.deepEqual(ids(clearQueue(queue)), []);
  assert.deepEqual(ids(clearWatched(queue, i => i.id !== 'z', queue[0])), ['x', 'z']);
});

test('queue items skip ids that left the library', () => {
  assert.deepEqual(ids(queueItems(['b', 'gone', 'a'], [movie('a'), movie('b')])), ['b', 'a']);
});

test('queue copy', () => {
  assert.equal(queueKicker(ep('a', 'a', 1), { name: 'Show', code: 'S1 E2' }), 'Show · S1 E2');
  assert.equal(queueKicker(movie('m'), { year: 2024 }), 'Movie · 2024');
  assert.equal(queueKicker(movie('m'), { watched: true }), 'Watched · Movie');
  assert.equal(queueToast(0, 'x'), 'Already in your queue.');
  assert.equal(queueToast(1, 'Heat'), 'Added “Heat” to the queue.');
  assert.equal(queueToast(3, 'x'), 'Added 3 items to the queue.');
  assert.equal(autoplayHint(ep('a', 'a', 1)), 'Plays the next episode when one ends');
  assert.equal(autoplayHint(movie('m')), 'Plays the next item when one ends');
});

test('episode state, resume and history labels', () => {
  const fmt = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  assert.equal(episodeState({ completed: true, position: 5 }, fmt), 'Watched');
  assert.equal(episodeState({ completed: false, position: 125 }, fmt), '2:05 watched');
  assert.equal(episodeState({ completed: false, position: 0 }, fmt), '');
  assert.equal(episodeState(undefined, fmt), '');
  assert.equal(resumeLabel('', '12:34'), 'Resume 12:34');
  assert.equal(resumeLabel('S1 E2', '12:34'), 'Resume S1 E2 · 12:34');
  assert.equal(resumeLabel('Prelude', '1:00'), 'Resume Prelude · 1:00');
  assert.equal(stoppedAt({ position: 60, duration: 600 }, fmt), 'Stopped at 1:00 of 10:00');
  assert.equal(stoppedAt({ position: 60 }, fmt), 'Stopped at 1:00');
});

test('mark and save labels', () => {
  assert.equal(markSeasonLabel(false), 'Mark season watched'); assert.equal(markSeasonLabel(true), 'Mark season unwatched');
  assert.equal(markShowLabel(false), 'Mark show watched'); assert.equal(markShowLabel(true), 'Mark show unwatched');
  assert.equal(seasonChip('Season 1', 3, 8), 'Season 1 3/8');
  assert.equal(saveLabel('idle', false), 'Save offline'); assert.equal(saveLabel('idle', true), 'Save episode offline'); assert.equal(saveLabel('saved', true), 'Saved offline');
  assert.equal(saveSeasonLabel(1), 'Save season 1 offline'); assert.equal(saveSeasonLabel(0), 'Save specials offline'); assert.equal(saveSeasonLabel('Extras'), 'Save Extras offline');
  assert.equal(saveFromLabel('S1 E2'), 'Save from S1 E2 to season end'); assert.equal(saveFromLabel('S1 E2', 'Extras'), 'Save from S1 E2 to the end of Extras');
  assert.equal(savePace(8), '8 episodes · saved two at a time'); assert.equal(savePace(1), '1 episode · saved two at a time');
});

test('production facts and starring', () => {
  assert.deepEqual(productionFacts(undefined), []); assert.deepEqual(productionFacts({}), []);
  assert.deepEqual(productionFacts({ type: 'movie', companies: ['A', 'B', 'C'], directors: ['D'], budget: 12e6, revenue: 4e7, countries: ['PL'] }),
    [['Production companies', 'A, B', '1 more'], ['Directors', 'D', ''], ['Budget', '$12M', '$40M box office'], ['Made in', 'PL', '']]);
  assert.equal(productionFacts({ type: 'tv', directors: ['D'] }).length, 0);
  assert.deepEqual(starring({ cast: ['a', 'b', 'c', 'd'].map(name => ({ name })) }), { value: 'a, b', sub: 'c, d' });
  assert.equal(starring({}), null);
});

test('additions count unique new ids and removals touch only what is named', () => {
  const { newIds, withoutIds } = require('../packages/core/client/queue.js');
  assert.deepEqual(newIds(['a', 'a', 'b'], [movie('b'), movie('c'), movie('c')]), ['c']);
  assert.deepEqual(newIds(['a'], [movie('a')]), []);
  assert.deepEqual(withoutIds(['a', 'gone', 'b'], ['b']), ['a', 'gone']);
});

test('kicker without a show name, clear copy and credits label', () => {
  const { queueKicker, CLEAR_QUEUE_TITLE, CLEAR_QUEUE_BODY, nextLabel } = require('../packages/core/client/queue.js');
  assert.equal(queueKicker(ep('a', 'a', 1), { code: 'S1 E2' }), 'S1 E2');
  assert.equal(queueKicker(ep('a', 'a', 1), { code: 'S1 E2', watched: true }), 'Watched · S1 E2');
  assert.equal(CLEAR_QUEUE_TITLE, 'Clear the queue?');
  assert.equal(CLEAR_QUEUE_BODY, 'Everything waiting in the queue is removed. Your library and watch progress are not touched.');
  assert.equal(nextLabel(ep('a', 'a', 2)), 'Next episode'); assert.equal(nextLabel(movie('m')), 'Next movie');
});

test('the last episode moves to a different title even if earlier episodes are unwatched', () => {
  const pilot = ep('a1', 'a', 1), finale = ep('a5', 'a', 5), other = movie('m');
  const alternate = { ...ep('a6', 'a', 6), seasonGroup: 'Alternative cut' };
  const finished = movie('seen'), done = item => item === finished;
  assert.equal(nextInQueue([pilot, alternate, finished, finale, other], finale, done), other);
  assert.equal(nextInQueue([pilot, alternate, finished, finale], finale, done), undefined);
});

test('undoing a failed change touches only what that change did', () => {
  const q = text => text.split('');
  const undo = (current, before, after) => undoQueueChange(q(current), q(before), q(after)).join('');
  assert.equal(undo('z', 'xyz', 'yz'), 'xz', 'a later removal of y stays');
  assert.equal(undo('ac', 'abc', 'ac'), 'abc');
  assert.equal(undo('', 'abc', ''), 'abc', 'a failed clear');
  assert.equal(undo('ad', 'ab', 'a'), 'abd', 'a later addition stays behind');
  assert.equal(undo('abxd', 'ab', 'abx'), 'abd', 'only the failed addition goes');
  assert.equal(undo('cab', 'abc', 'cab'), 'abc', 'a failed reorder');
  assert.equal(undo('cbd', 'abc', 'cab'), 'bcd', 'a title removed since the reorder stays removed');
  assert.equal(undo('mabn', 'abm', 'mab'), 'abmn');
});

test('failed and successful writes in sequence end on what the server holds', () => {
  const run = (start, writes) => {
    const track = createQueueUndo();
    let shown = start;
    const sent = writes.map(([change, ok]) => {
      const before = shown;
      shown = change(shown);
      return { ok, write: track(before, shown) };
    });
    for (const { ok, write } of sent) if (ok) write.kept(); else shown = write.failed()(shown);
    return shown.join(' ');
  };
  const remove = id => ids => ids.filter(other => other !== id), add = id => ids => [...ids, id], clear = () => [];
  const xyz = ['x', 'y', 'z'];
  assert.equal(run(xyz, [[remove('x'), false], [remove('y'), true]]), 'x z');
  assert.equal(run(xyz, [[remove('x'), true], [remove('y'), false]]), 'y z');
  assert.equal(run(xyz, [[remove('x'), false], [remove('y'), false]]), 'x y z');
  assert.equal(run(xyz, [[remove('x'), false], [clear, true]]), 'x');
  assert.equal(run(xyz, [[add('a'), false], [remove('a'), false]]), 'x y z', 'a never-saved title does not come back');
  assert.equal(run(xyz, [[add('a'), false], [add('b'), true], [remove('z'), false]]), 'x y z b');
});


test('a later write failing first leaves the earlier one to be undone as it was issued', () => {
  const track = createQueueUndo(), xyz = ['x', 'y', 'z'];
  const added = track(xyz, [...xyz, 'a']), removed = track([...xyz, 'a'], xyz);
  let shown = removed.failed()(xyz);
  shown = added.failed()(shown);
  assert.deepEqual(shown, xyz);
});

test('titles restored with no old neighbour shown go ahead of later additions', () => {
  assert.deepEqual(undoQueueChange(['w'], ['x', 'y', 'z'], []), ['x', 'y', 'z', 'w']);
});
