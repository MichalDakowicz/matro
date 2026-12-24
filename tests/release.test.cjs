const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { version } = require('../package.json');
const versionCode = require('../apps/mobile/version-code.cjs');
const { isDue, draftOf } = require('../scripts/release.cjs');
const { nextDraft, whyNot } = require('../scripts/release-android.cjs');

const release = (tag_name, more) => ({ tag_name, draft: false, prerelease: false, ...more });
const published = [release('v0.10.1'), release('v0.9.4'), release('mobile-v0.2.1'), release('v0.7.10', { draft: true })];

// A merge that raises the version without notes would fail only on main, after the merge.
test('the version can be released: it has notes and an Android version code', () => {
  assert.ok(fs.readFileSync(path.join(__dirname, `../docs/releases/${version}.md`), 'utf8').trim());
  assert.ok(versionCode(version) > 32);
});

// Android refuses an update whose code does not rise, and 0.10.1 went out with 32.
test('the Android version code rises with every version', () => {
  const codes = ['0.10.2', '0.10.10', '0.11.0', '0.99.999', '0.100.0', '1.0.0', '1.0.1', '2.0.0'].map(versionCode);
  assert.ok(codes[0] > 32);
  assert.deepEqual(codes, [...new Set(codes)].sort((a, b) => a - b));
  for (const wrong of ['0.1000.0', '0.11.0-rc.1', '0.11', undefined]) assert.throws(() => versionCode(wrong), String(wrong));
});

// Text order puts 0.9.4 above 0.10.1. A second release of 0.10.1 would change files people already have.
test('a version is due only above every published release', () => {
  for (const [candidate, due] of [['0.10.2', true], ['0.11.0', true], ['0.10.1', false], ['0.10.0', false], ['0.9.5', false], ['0.11.0-rc.1', false]]) {
    assert.equal(isDue(candidate, published), due, candidate);
  }
  assert.equal(isDue('0.11.0', [...published, release('v0.11.0', { draft: true })]), true, 'its own draft does not count');
  assert.equal(isDue('0.11.0', [...published, release('v0.11.0', { prerelease: true })]), false, 'a published prerelease of it does');
});

// 0.7.10 has been a draft since November: it must never be picked up and published over 0.10.1.
test('the PC finishes the highest draft that is due', () => {
  assert.equal(nextDraft(published), undefined);
  const drafts = ['v0.10.2', 'v0.11.0', 'v0.10.9'].map(tag => release(tag, { draft: true }));
  assert.equal(nextDraft([...published, ...drafts]).tag_name, 'v0.11.0');
  assert.throws(() => draftOf('0.11.0', [...drafts, ...drafts]), /2 drafts/);
});

test('an APK is not published with a draft that moved, is incomplete or is about to move', () => {
  const commit = 'a'.repeat(40), other = 'b'.repeat(40);
  const installer = { name: 'Matro.Setup.0.11.0.exe', state: 'uploaded', digest: 'sha256:1' };
  const state = ({ draft, ...more } = {}) => ({
    version: '0.11.0', commit, runs: [{ status: 'completed' }], tags: [],
    releases: [...published, release('v0.11.0', { draft: true, target_commitish: commit, assets: [installer], ...draft })], ...more
  });
  assert.equal(whyNot(state()), null);
  for (const [change, reason] of [
    [{ draft: { target_commitish: other } }, /moved/],
    [{ draft: { assets: [] } }, /no complete Windows installer/],
    [{ draft: { assets: [{ ...installer, state: 'starter' }] } }, /no complete Windows installer/],
    [{ draft: { draft: false } }, /published already/],
    [{ releases: published }, /no draft/],
    [{ runs: [{ status: 'completed' }, { status: 'in_progress' }] }, /still running/],
    [{ tags: [{ ref: 'refs/tags/v0.11.0', object: { sha: other } }] }, /another commit/]
  ]) assert.match(whyNot(state(change)), reason);
  // GitHub answers with every tag that starts alike.
  assert.equal(whyNot(state({ tags: [{ ref: 'refs/tags/v0.11.0-old', object: { sha: other } }] })), null);
});
