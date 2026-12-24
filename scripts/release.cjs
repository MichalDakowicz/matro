// The Windows half of a release, used by CI on main (.github/workflows/ci.yml). The home server adds the APK and publishes: docs/releasing.md.
//   node scripts/release.cjs due                        prints the version when it is above every published release
//   node scripts/release.cjs draft <folder> [--dry-run] puts the installer from the folder on the draft release
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { repository, isNewerRelease } = require('../packages/core/desktop/update-check.cjs');

const repo = process.env.GITHUB_REPOSITORY || repository;
const gh = (args, input) => execFileSync('gh', args, { encoding: 'utf8', input, maxBuffer: 2 ** 26, stdio: ['pipe', 'pipe', 'inherit'] });
const github = {
  // Without write access GitHub leaves the drafts out.
  releases: () => JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${repo}/releases?per_page=100`])).flat(),
  api(route, method = 'GET', body) {
    const answer = gh(['api', '-X', method, `repos/${repo}/${route}`, ...(body ? ['--input', '-'] : [])], body && JSON.stringify(body));
    return answer ? JSON.parse(answer) : null;
  },
  upload: (tag, file) => gh(['release', 'upload', tag, file, '--clobber', '-R', repo])
};

const isStable = release => !release.prerelease && /^v\d+\.\d+\.\d+$/.test(release.tag_name);
/** A version is due once: when it is above every published stable release. */
const isDue = (version, releases) => isNewerRelease(version, '0.0.0') && releases.filter(release => !release.draft).every(release =>
  release.tag_name !== `v${version}` && (!isStable(release) || isNewerRelease(version, release.tag_name)));

/** The notes and the line that proves to the home server which commit the installer is from. It publishes nothing without it, and takes it out. */
function draftText(notes, commit, sha256, file) {
  if (!/^[0-9a-f]{40}$/.test(commit) || !/^[0-9a-f]{64}$/.test(sha256) || !/^\S+$/.test(file)) throw new Error(`No proof possible for ${file} from commit ${commit}.`);
  return `${notes.trim()}\n\n<!-- cd ${commit} ${sha256} ${file} -->\n`;
}

function writeDraft({ version, commit, folder, notes, dryRun }, { releases, api, upload } = github) {
  const tag = `v${version}`, name = `Matro.Setup.${version}.exe`, installer = path.join(folder, name);
  const sha256 = createHash('sha256').update(fs.readFileSync(installer)).digest('hex');
  // tag_name each time: GitHub drops the tag of a draft that is changed without it.
  const fields = { tag_name: tag, target_commitish: commit, name: `Matro ${version}`, body: draftText(notes, commit, sha256, name) };
  const all = releases();
  if (!isDue(version, all)) return console.log(`${tag} is not above the last published release any more. Nothing changed.`);
  const drafts = all.filter(release => release.draft && release.tag_name === tag);
  if (drafts.length > 1) throw new Error(`There are ${drafts.length} drafts for ${tag}. Delete all but one on GitHub.`);
  let [draft] = drafts;
  // A rerun of an old run must not take the draft back.
  if (draft && api(`compare/${encodeURIComponent(draft.target_commitish)}...${commit}`).status === 'behind') {
    return console.log(`The draft ${tag} already holds the newer commit ${draft.target_commitish}. Nothing changed.`);
  }
  console.log(`${draft ? 'Updating' : 'Creating'} the draft ${tag} for ${commit} with ${name}, ${fs.statSync(installer).size} bytes\n${fields.body}`);
  if (dryRun) return console.log('Dry run: nothing changed.');
  if (draft) {
    // The server may have published it a moment ago.
    if (!api(`releases/${draft.id}`).draft) return console.log(`${tag} was just published. Nothing changed.`);
    for (const asset of draft.assets) api(`releases/assets/${asset.id}`, 'DELETE');
    api(`releases/${draft.id}`, 'PATCH', fields);
  } else draft = api('releases', 'POST', { ...fields, draft: true });
  upload(tag, installer);
  const asset = api(`releases/${draft.id}`).assets.find(item => item.name === name);
  if (asset?.state !== 'uploaded' || asset.digest !== `sha256:${sha256}`) throw new Error('GitHub did not keep the installer as it was built. Run this job again.');
}

module.exports = { isDue, draftText, writeDraft };

if (require.main === module) {
  const [step, folder] = process.argv.slice(2), { version } = require('../package.json');
  if (step === 'due') {
    if (isDue(version, github.releases())) console.log(version);
  } else if (step === 'draft' && folder) {
    const notes = fs.readFileSync(path.join(__dirname, `../docs/releases/${version}.md`), 'utf8');
    writeDraft({ version, commit: process.env.GITHUB_SHA, folder, notes, dryRun: process.argv.includes('--dry-run') });
  } else throw new Error('Use: release.cjs due | draft <folder> [--dry-run]');
}
