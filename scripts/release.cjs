// Which releases are due, and the draft one. CI runs `due` and `draft` on main (.github/workflows/ci.yml), release-android.cjs publishes.
//   node scripts/release.cjs due                        prints the version when it is above every published release
//   node scripts/release.cjs draft <folder> [--dry-run] puts the installer from the folder on the draft release
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { repository, isNewerRelease } = require('../packages/core/desktop/update-check.cjs');

const repo = process.env.GITHUB_REPOSITORY || repository;
const installerName = version => `Matro.Setup.${version}.exe`;
const apkName = version => `Matro-${version}-android.apk`;

const gh = (args, input) => execFileSync('gh', args, { encoding: 'utf8', input, maxBuffer: 2 ** 26, stdio: ['pipe', 'pipe', 'inherit'] });
const api = (route, method = 'GET', body) => {
  const answer = gh(['api', '-X', method, `repos/${repo}${route && `/${route}`}`, ...(body ? ['--input', '-'] : [])], body && JSON.stringify(body));
  return answer ? JSON.parse(answer) : null;
};
// Without write access GitHub leaves the drafts out.
const listReleases = () => JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${repo}/releases?per_page=100`])).flat();
const upload = (tag, files) => gh(['release', 'upload', tag, ...files, '--clobber', '-R', repo]);
const digestOf = file => `sha256:${createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`;

const isStable = release => !release.prerelease && /^v\d+\.\d+\.\d+$/.test(release.tag_name);
/** A version is due once: when it is above every published stable release. */
const isDue = (version, releases) => isNewerRelease(version, '0.0.0') && releases.filter(release => !release.draft).every(release =>
  release.tag_name !== `v${version}` && (!isStable(release) || isNewerRelease(version, release.tag_name)));

function draftOf(version, releases) {
  const drafts = releases.filter(release => release.draft && release.tag_name === `v${version}`);
  if (drafts.length > 1) throw new Error(`There are ${drafts.length} drafts for v${version}. Delete all but one on GitHub.`);
  return drafts[0];
}

function writeDraft(folder, dryRun) {
  const { version } = require('../package.json'), tag = `v${version}`, commit = process.env.GITHUB_SHA;
  const installer = path.join(folder, installerName(version)), releases = listReleases();
  if (!isDue(version, releases)) return console.log(`${tag} is not above the last published release any more. Nothing changed.`);
  const fields = { target_commitish: commit, name: `Matro ${version}`, body: fs.readFileSync(path.join(__dirname, `../docs/releases/${version}.md`), 'utf8') };
  let draft = draftOf(version, releases);
  // A rerun of an old run must not take the draft back.
  if (draft && api(`compare/${encodeURIComponent(draft.target_commitish)}...${commit}`).status === 'behind') {
    return console.log(`The draft ${tag} already holds the newer commit ${draft.target_commitish}. Nothing changed.`);
  }
  const digest = digestOf(installer);
  console.log(`${draft ? 'Updating' : 'Creating'} the draft ${tag} for ${commit} with ${path.basename(installer)}, ${fs.statSync(installer).size} bytes, ${digest}`);
  if (dryRun) return console.log('Dry run: nothing changed.');
  if (draft) {
    // Files first: a draft that names a commit never holds files of another one, wherever this stops.
    for (const asset of draft.assets) api(`releases/assets/${asset.id}`, 'DELETE');
    api(`releases/${draft.id}`, 'PATCH', fields);
  } else draft = api('releases', 'POST', { ...fields, tag_name: tag, draft: true });
  upload(tag, [installer]);
  const asset = api(`releases/${draft.id}`).assets.find(({ name }) => name === path.basename(installer));
  if (asset?.state !== 'uploaded' || asset.digest !== digest) throw new Error('GitHub did not keep the installer as it was built. Run this job again.');
}

module.exports = { repo, installerName, apkName, api, listReleases, upload, digestOf, isDue, draftOf };

if (require.main === module) {
  const [step, folder] = process.argv.slice(2);
  if (step === 'due') {
    const { version } = require('../package.json');
    if (isDue(version, listReleases())) console.log(version);
  } else if (step === 'draft' && folder) writeDraft(folder, process.argv.includes('--dry-run'));
  else throw new Error('Use: release.cjs due | draft <folder> [--dry-run]');
}
