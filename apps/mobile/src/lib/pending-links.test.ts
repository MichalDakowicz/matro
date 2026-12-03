import test from 'node:test';
import assert from 'node:assert/strict';
import { createPendingLinks } from './pending-links.ts';

const movie = { type: 'movie', tmdbId: 603, season: undefined, key: 'movie:603' } as const;
const show = { type: 'tv', tmdbId: 1399, season: 2, key: 'tv:1399' } as const;

test('a link is delivered once, on the server it arrived for', () => {
  const links = createPendingLinks();
  links.bind('https://a.test'); links.accept(movie);
  assert.deepEqual(links.take('https://a.test'), movie);
  assert.equal(links.take('https://a.test'), null);
});
test('a cold-start link that arrives before any server waits for the sign-in that follows', () => {
  const links = createPendingLinks();
  links.accept(movie);          // getInitialURL, no server chosen yet
  links.bind('https://a.test'); // the saved server connects: login screen
  assert.deepEqual(links.take('https://a.test'), movie); // after the sign-in
});
test('a link that arrives on the login screen survives the sign-in but not a server switch', () => {
  const links = createPendingLinks();
  links.bind('https://a.test'); links.accept(show);
  links.bind('https://a.test'); // login -> viewer of the same server
  assert.deepEqual(links.take('https://a.test'), show);
  links.accept(show); links.bind(null); links.bind('https://b.test');
  assert.equal(links.take('https://b.test'), null);
});
test('sign-out drops a link that has not opened', () => {
  const links = createPendingLinks();
  links.bind('https://a.test'); links.accept(movie);
  links.clear();
  assert.equal(links.take('https://a.test'), null);
  links.accept(show); // a new link after sign-out belongs to the next sign-in
  assert.deepEqual(links.take('https://a.test'), show);
});
test('a link kept for one server is not handed to another', () => {
  const links = createPendingLinks();
  links.bind('https://a.test'); links.accept(movie);
  assert.equal(links.take('https://b.test'), null);
  assert.equal(links.take('https://a.test'), null); // and taking it away is final
});
test('the newest link replaces an older one and listeners hear about it', () => {
  const links = createPendingLinks(); let heard = 0;
  const off = links.onAccept(() => heard++);
  links.bind('https://a.test'); links.accept(movie); links.accept(show);
  assert.equal(heard, 2); off(); links.accept(movie); assert.equal(heard, 2);
  assert.deepEqual(links.take('https://a.test'), movie);
});
