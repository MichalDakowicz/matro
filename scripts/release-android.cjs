// Builds and signs the Android app for the draft release, adds it there and publishes. How it all fits: docs/releasing.md.
//   node scripts/release-android.cjs [--dry-run]              everything; a dry run takes this checkout's commit and stops before GitHub
//   node scripts/release-android.cjs build <commit> <folder>  the three steps on their own
//   node scripts/release-android.cjs sign <folder>
//   node scripts/release-android.cjs publish <folder>
const { execFileSync, execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { isNewerRelease } = require('../packages/core/desktop/update-check.cjs');
const { repo, installerName, apkName, api, listReleases, upload, digestOf, isDue, draftOf } = require('./release.cjs');
const versionCode = require('../apps/mobile/version-code.cjs');

const root = path.join(__dirname, '..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
// The ignored files are only in the main checkout, also when this runs in a worktree.
const main = path.dirname(git('rev-parse', '--path-format=absolute', '--git-common-dir'));
const credentials = name => path.join(main, 'credentials', name);
const googleServices = path.join(main, 'apps/mobile/google-services.json');

const JAVA_HOME = process.env.JAVA_HOME || 'C:/Program Files/Java/jdk-20';
const ANDROID_HOME = process.env.ANDROID_HOME || 'C:/Android/sdk';
const exe = process.platform === 'win32' ? '.exe' : '';
const java = path.join(JAVA_HOME, `bin/java${exe}`);
const tool = name => path.join(ANDROID_HOME, 'build-tools/37.0.0', name);
const apksigner = (args, options) => execFileSync(java, ['-jar', tool('lib/apksigner.jar'), ...args], { encoding: 'utf8', ...options });

const DEBUG_KEY = 'fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c';
const RELEASE_KEY = 'a47ca0b1394cf87c7d3f3446576d5fa3e3da8deb66f7bfe0b229e9cab627130b';

const step = text => console.log(`\n== ${text}`);
const need = files => {
  const missing = files.filter(file => !fs.existsSync(file));
  if (missing.length) throw new Error(`Missing: ${missing.join(', ')}`);
};
const readInfo = folder => JSON.parse(fs.readFileSync(path.join(folder, 'release.json'), 'utf8'));

function checkBuildTools() {
  // Without google-services.json the app builds fine and never gets a push alert.
  need([googleServices, java, path.join(ANDROID_HOME, 'platform-tools')]);
}
function checkSigningTools() {
  need([java, tool('lib/apksigner.jar'), tool(`zipalign${exe}`), tool(`aapt2${exe}`),
    ...['matro-release.jks', 'matro-release.properties', 'matro.lineage', 'old-debug.keystore'].map(credentials)]);
}

/** What the build may see: no tokens, no npm settings and no path into the checkout that holds the key. */
function buildEnv() {
  const keep = ['PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'OS', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'USERNAME', 'APPDATA', 'LOCALAPPDATA',
    'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'LANG'];
  const env = Object.fromEntries(Object.entries(process.env).map(([name, value]) => [name.toUpperCase(), value]).filter(([name]) => keep.includes(name)));
  const inside = folder => !path.relative(main, folder).startsWith('..') && !path.isAbsolute(path.relative(main, folder));
  env.PATH = env.PATH.split(path.delimiter).filter(folder => folder && !inside(folder)).join(path.delimiter);
  return { ...env, JAVA_HOME, ANDROID_HOME, CI: '1', EXPO_NO_TELEMETRY: '1' };
}

function build(commit, folder) {
  checkBuildTools();
  commit = git('rev-parse', '--verify', `${commit}^{commit}`);
  const { version } = JSON.parse(git('show', `${commit}:package.json`));
  // A short path: the native build breaks on long ones on Windows.
  const work = path.join(path.parse(root).root, `mr-${commit.slice(0, 7)}`), app = path.join(work, 'apps/mobile'), options = { cwd: work, env: buildEnv(), stdio: ['ignore', 'inherit', 'inherit'] };
  step(`Building ${version} from ${commit} in ${work}`);
  fs.rmSync(work, { recursive: true, force: true });
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(work);
  try {
    git('-c', 'core.autocrlf=false', 'archive', '--format=tar', '-o', path.join(work, 'source.tar'), commit);
    execFileSync('tar', ['-xf', 'source.tar'], options);
    fs.copyFileSync(googleServices, path.join(app, 'google-services.json'));
    execSync('npm ci --ignore-scripts --no-audit --no-fund', options);
    execFileSync(process.execPath, [path.join(work, 'node_modules/expo/bin/cli'), 'prebuild', '--platform', 'android', '--no-install'], { ...options, cwd: app });
    // One worker per core ran Windows out of memory beside other work, and that kills programs that have nothing to do with it.
    // The wrapper's jar instead of gradlew.bat, which cannot take a Java path with a space. The Java path wins over the one in ~/.gradle.
    execFileSync(java, ['-cp', 'gradle/wrapper/gradle-wrapper.jar', 'org.gradle.wrapper.GradleWrapperMain', ':app:assembleRelease', '--no-daemon', '--console=plain', '--max-workers=4',
      '-PreactNativeArchitectures=arm64-v8a,x86_64', `-Dorg.gradle.java.home=${JAVA_HOME}`], { ...options, cwd: path.join(app, 'android') });
    fs.mkdirSync(folder, { recursive: true });
    fs.copyFileSync(path.join(app, 'android/app/build/outputs/apk/release/app-release.apk'), path.join(folder, 'unsigned.apk'));
    // Last, so its presence means the APK beside it is whole.
    fs.writeFileSync(path.join(folder, 'release.json'), JSON.stringify({ version, commit }));
  } finally {
    try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 1000 }); }
    catch (error) { console.warn(`Could not remove ${work}: ${error.message}`); }
  }
}

/** The only step that reads credentials/. The exact signing is explained in apps/mobile/SIGNING.md. */
function sign(folder) {
  checkSigningTools();
  const { version } = readInfo(folder), aligned = path.join(folder, 'aligned.apk'), signed = path.join(folder, apkName(version));
  step(`Signing ${path.basename(signed)}`);
  const password = /^password=(.*)$/m.exec(fs.readFileSync(credentials('matro-release.properties'), 'utf8'))?.[1].trim();
  if (!password) throw new Error('matro-release.properties has no password= line.');
  execFileSync(tool(`zipalign${exe}`), ['-P', '16', '-f', '4', path.join(folder, 'unsigned.apk'), aligned]);
  apksigner(['sign', '--ks', credentials('old-debug.keystore'), '--ks-pass', 'pass:android', '--ks-key-alias', 'androiddebugkey',
    '--next-signer', '--ks', credentials('matro-release.jks'), '--ks-pass', 'stdin', '--ks-key-alias', 'matro',
    '--lineage', credentials('matro.lineage'), '--rotation-min-sdk-version', '28', '--out', signed, aligned], { input: `${password}\n` });
  fs.rmSync(aligned);
  verify(folder);
}

/** Phones refuse the update, or lose the way to the next one, when any of this is off. */
function verify(folder) {
  const { version } = readInfo(folder), apk = path.join(folder, apkName(version));
  const certificates = text => [...text.matchAll(/certificate SHA-256 digest: (\w+)/g)].map(match => match[1]).join();
  const modern = apksigner(['verify', '-v', '--print-certs', '--min-sdk-version', '28', apk]);
  const old = apksigner(['verify', '-v', '--print-certs', '--min-sdk-version', '24', '--max-sdk-version', '27', apk]);
  const lineage = apksigner(['lineage', '--in', apk, '--print-certs']);
  const badging = execFileSync(tool(`aapt2${exe}`), ['dump', 'badging', apk], { encoding: 'utf8' });
  const checks = {
    'v2 signature': /v2 scheme .*: true/.test(old),
    'v3 signature': /v3 scheme .*: true/.test(modern),
    'signer on Android 9 and later': certificates(modern) === RELEASE_KEY,
    'signer on Android 7 and 8': certificates(old) === DEBUG_KEY,
    'lineage from the old key': certificates(lineage) === `${DEBUG_KEY},${RELEASE_KEY}` && /Has rollback capability\s*: false/.test(lineage.split('Signer #2')[0]),
    'name and version': badging.startsWith(`package: name='com.michaldakowicz.matroreceiver' versionCode='${versionCode(version)}' versionName='${version}'`),
    'ARM64 and x86-64': /^native-code: 'arm64-v8a' 'x86_64'\s*$/m.test(badging)
  };
  console.log(modern.split('\n').filter(line => /scheme v[23] |certificate (DN|SHA-256)|scheme \(APK Signature Scheme v[23]\)/.test(line)).join('\n'));
  console.log(badging.split('\n')[0]);
  const wrong = Object.keys(checks).filter(name => !checks[name]);
  if (wrong.length) throw new Error(`${path.basename(apk)} is wrong: ${wrong.join(', ')}.`);
  console.log(`${path.basename(apk)}: ${fs.statSync(apk).size} bytes, ${digestOf(apk)}, all checks passed`);
}

/** The draft to finish: the highest one above the last published release. */
const nextDraft = releases => releases.filter(release => release.draft && /^v\d/.test(release.tag_name) && isDue(release.tag_name.slice(1), releases))
  .sort((a, b) => isNewerRelease(a.tag_name, b.tag_name) ? -1 : 1)[0];

/** Why the APK of this commit may not go out with the draft now. Null: it may. */
function whyNot({ version, commit, releases, runs, tags }) {
  const tag = `v${version}`, draft = draftOf(version, releases);
  if (!isDue(version, releases)) return `${tag} is published already, or a newer release is.`;
  if (!draft) return `There is no draft ${tag}. CI makes it after green tests on main.`;
  if (draft.target_commitish !== commit) return `The draft ${tag} moved from ${commit} to ${draft.target_commitish}. Run this again to build the new commit.`;
  if (runs.some(run => run.status !== 'completed')) return 'CI is still running on main and may move the draft. Run this again when it is done.';
  if (!draft.assets.some(asset => asset.name === installerName(version) && asset.state === 'uploaded' && asset.digest)) return `The draft ${tag} has no complete Windows installer. Run its CI job again.`;
  // GitHub would keep an existing tag and publish these files under other code.
  if (tags.some(({ ref, object }) => ref === `refs/tags/${tag}` && object.sha !== commit)) return `The tag ${tag} exists on another commit.`;
  return null;
}
const checkDraft = (version, commit) => {
  const reason = whyNot({
    version, commit,
    // The runs before the releases: a run that ends in between has already moved the draft.
    runs: api('actions/workflows/ci.yml/runs?event=push&branch=main&per_page=30').workflow_runs,
    releases: listReleases(),
    tags: api(`git/matching-refs/tags/v${version}`)
  });
  if (reason) throw new Error(reason);
};

function publish(folder) {
  const { version, commit } = readInfo(folder), tag = `v${version}`, apk = path.join(folder, apkName(version)), sums = path.join(folder, 'SHA256SUMS.txt');
  verify(folder);
  checkDraft(version, commit);
  step(`Adding the APK to the draft ${tag}`);
  const { assets } = draftOf(version, listReleases()), installer = assets.find(asset => asset.name === installerName(version));
  fs.writeFileSync(sums, `${digestOf(apk).slice(7)}  ${path.basename(apk)}\n${installer.digest.slice(7)}  ${installer.name}\n`);
  upload(tag, [apk, sums]);

  // Again after the upload, which takes minutes: only this state goes out.
  checkDraft(version, commit);
  const draft = draftOf(version, listReleases());
  const expected = { [path.basename(apk)]: digestOf(apk), [installer.name]: installer.digest, 'SHA256SUMS.txt': digestOf(sums) };
  if (draft.assets.length !== 3 || !draft.assets.every(asset => asset.state === 'uploaded' && asset.digest === expected[asset.name])) {
    throw new Error(`The draft ${tag} does not hold exactly the installer, the APK and SHA256SUMS.txt. Look at it on GitHub, then run this again.`);
  }
  step(`Publishing ${tag}`);
  api(`releases/${draft.id}`, 'PATCH', { draft: false, make_latest: 'true' });
  const live = api('releases/latest');
  if (live.tag_name !== tag || api(`commits/${tag}`).sha !== commit) throw new Error(`${tag} was published but is not the latest release at ${commit}. Look at it on GitHub.`);
  fs.rmSync(path.join(folder, 'unsigned.apk'));
  console.log(`Published ${live.html_url}\nThe signed APK stays in ${folder}`);
}

function releaseAndroid(dryRun) {
  checkBuildTools();
  checkSigningTools();
  if (!api('').permissions?.push) throw new Error(`gh is not signed in with write access to ${repo}.`);
  let version, commit;
  if (dryRun) {
    commit = git('rev-parse', 'HEAD');
    ({ version } = JSON.parse(git('show', `${commit}:package.json`)));
  } else {
    const draft = nextDraft(listReleases());
    if (!draft) throw new Error('No draft release is waiting. CI makes one when a merge raises the version in package.json.');
    version = draft.tag_name.slice(1);
    commit = draft.target_commitish;
    checkDraft(version, commit);
    git('fetch', '--quiet', 'origin', 'main');
    if (git('merge-base', commit, 'FETCH_HEAD') !== commit) throw new Error(`The draft's commit ${commit} is not on main.`);
    if (JSON.parse(git('show', `${commit}:package.json`)).version !== version) throw new Error(`The version in ${commit} is not ${version}.`);
  }
  const folder = path.join(root, 'dist/android', `${version}-${commit.slice(0, 12)}`);
  if (fs.existsSync(path.join(folder, 'release.json')) && fs.existsSync(path.join(folder, 'unsigned.apk'))) step(`Using the APK already built from ${commit}`);
  else build(commit, folder);
  sign(folder);
  if (dryRun) return console.log(`\nDry run: nothing went to GitHub. The signed APK is in ${folder}`);
  publish(folder);
}

module.exports = { nextDraft, whyNot };

if (require.main === module) {
  const args = process.argv.slice(2), [name, ...rest] = args;
  try {
    if (!name || name === '--dry-run') releaseAndroid(Boolean(name));
    else if (name === 'build' && rest.length === 2) build(rest[0], path.resolve(rest[1]));
    else if (name === 'sign' && rest.length === 1) sign(path.resolve(rest[0]));
    else if (name === 'publish' && rest.length === 1) publish(path.resolve(rest[0]));
    else throw new Error('Use: release-android.cjs [--dry-run] | build <commit> <folder> | sign <folder> | publish <folder>');
  } catch (error) {
    console.error(`\nStopped: ${error.message}`);
    process.exitCode = 1;
  }
}
