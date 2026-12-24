const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { version } = require('../package.json');
const versionCode = require('../apps/mobile/version-code.cjs');
const { isDue, draftText, writeDraft } = require('../scripts/release.cjs');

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

const [first, second] = ['a'.repeat(40), 'b'.repeat(40)];
// As the home server reads it: commit, checksum, name.
const proofs = body => [...body.matchAll(/<!-- cd ([0-9a-f]{40}) ([0-9a-f]{64}) (\S+) -->/g)].map(match => match.slice(1));

/** GitHub as far as the draft needs it, also that a draft changed without its tag loses it. */
function fakeGitHub(status = 'ahead') {
  const list = [...published.map((item, id) => ({ id, assets: [], ...item }))];
  return {
    list,
    releases: () => structuredClone(list),
    api(route, method = 'GET', body) {
      if (route.startsWith('compare/')) return { status };
      if (route === 'releases') return list[list.push({ id: list.length, assets: [], ...body }) - 1];
      const id = Number(route.split('/').pop());
      if (method === 'DELETE') return void list.forEach(item => { item.assets = item.assets.filter(asset => asset.id !== id); });
      if (method === 'PATCH') Object.assign(list[id], { tag_name: 'untagged' }, body);
      return list[id];
    },
    upload(tag, file) {
      const digest = `sha256:${createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`;
      list.find(item => item.draft && item.tag_name === tag).assets.push({ id: 100, name: path.basename(file), state: 'uploaded', digest });
    }
  };
}

function build(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'matro-release-'));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  return (github, commit, content) => {
    fs.writeFileSync(path.join(folder, 'Matro.Setup.0.11.0.exe'), content);
    writeDraft({ version: '0.11.0', commit, folder, notes: '# Matro 0.11.0\n\nNew things.\n' }, github);
    return github.list.filter(item => item.tag_name === 'v0.11.0');
  };
}

// The server publishes nothing without the line for this commit and this file, and a second draft or an old line would leave it stuck.
test('a newer commit moves the same draft with its installer and its proof', t => {
  const github = fakeGitHub(), run = build(t);
  for (const [commit, content] of [[first, 'one'], [first, 'one again'], [second, 'two']]) {
    const drafts = run(github, commit, content), [draft] = drafts, sha256 = createHash('sha256').update(content).digest('hex');
    assert.equal(drafts.length, 1);
    assert.ok(draft.draft && draft.target_commitish === commit && draft.body.startsWith('# Matro 0.11.0\n\nNew things.\n'));
    assert.deepEqual(draft.assets.map(asset => asset.digest), [`sha256:${sha256}`]);
    assert.deepEqual(proofs(draft.body), [[commit, sha256, 'Matro.Setup.0.11.0.exe']]);
  }
});

// Rerunning an old run on GitHub would put old code back, or change what people have already downloaded.
test('a late run leaves a newer draft and a published release alone', t => {
  const run = build(t), behind = fakeGitHub('behind');
  run(behind, second, 'two');
  const before = structuredClone(behind.list);
  run(behind, first, 'one');
  assert.deepEqual(behind.list, before);

  const github = fakeGitHub(), [draft] = run(github, first, 'one'), stale = github.releases();
  draft.draft = false;
  const live = structuredClone(github.list);
  run(github, second, 'two');
  run({ ...github, releases: () => stale }, second, 'two');
  assert.deepEqual(github.list, live);
});

// A line the server cannot read looks fine on GitHub and leaves the release stuck.
test('a proof with a wrong commit, checksum or name is refused', () => {
  const sha256 = 'c'.repeat(64);
  assert.equal(proofs(draftText('Notes', first, sha256, 'a.exe')).length, 1);
  for (const wrong of [[undefined, sha256, 'a.exe'], ['main', sha256, 'a.exe'], [first, `sha256:${sha256}`, 'a.exe'], [first, sha256, 'a b.exe']]) {
    assert.throws(() => draftText('Notes', ...wrong), /No proof/);
  }
});
