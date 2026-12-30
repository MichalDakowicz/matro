const fs = require('node:fs/promises');
const path = require('node:path');
const { describe } = require('./media-scan.cjs');
const { movieEditions } = require('./server/movie-editions');
const { editionFilename, sanitizeEditionLabel } = require('./client/season-editions.js');

const SUBTITLE_EXT = new Set(['srt', 'vtt', 'ass', 'ssa']);

const containsPath = (root, file) => {
  const relative = path.relative(root, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};

// Verify the renamed destination will group with the target episode under the scanner's edition rules.
function verifyEditionMerge({ targetPath, destPath, groupKey, season, episode }) {
  if (!Number.isInteger(season) || season <= 0 || !Number.isInteger(episode) || episode <= 0) return false;
  const targetInfo = describe(targetPath);
  const destInfo = describe(destPath);
  const targetRow = { kind: 'show', groupKey, seasonGroup: null, season, episode, title: targetInfo.title, year: targetInfo.year };
  const destRow = { kind: 'show', groupKey, seasonGroup: null, season, episode: destInfo.episode ?? destInfo.folderEpisode ?? episode, title: destInfo.title, year: destInfo.year };
  const rows = new Map([[targetPath, targetRow], [destPath, destRow]]);
  const editions = movieEditions([{ file: targetPath }, { file: destPath }], rows);
  const a = editions.get(targetPath), b = editions.get(destPath);
  return Boolean(a && b && a.episode && b.episode && a.group === b.group);
}

async function findMatchingSidecars(sourcePath, destPath) {
  const sourceDir = path.dirname(sourcePath), destDir = path.dirname(destPath);
  const sourceStem = path.basename(sourcePath, path.extname(sourcePath));
  const destStem = path.basename(destPath, path.extname(destPath));
  let names;
  try { names = await fs.readdir(sourceDir); } catch { return []; }
  const prefix = `${sourceStem.toLowerCase()}.`;
  const candidates = names.filter(name => SUBTITLE_EXT.has(path.extname(name).slice(1).toLowerCase()) && name.toLowerCase().startsWith(prefix));
  const moves = [];
  for (const name of candidates) {
    const from = path.join(sourceDir, name);
    const stat = await fs.lstat(from).catch(() => null);
    if (!stat || !stat.isFile()) continue;
    const to = path.join(destDir, destStem + name.slice(sourceStem.length));
    const exists = await fs.lstat(to).then(() => true, error => error.code !== 'ENOENT');
    if (!exists) moves.push({ from, to });
  }
  return moves;
}

async function moveFile(from, to) {
  try {
    await fs.rename(from, to);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    await fs.copyFile(from, to, fs.constants.COPYFILE_EXCL);
    try { await fs.unlink(from); }
    catch (inner) { await fs.unlink(to).catch(() => {}); throw inner; }
  }
}

async function executeEditionMoves(plans) {
  const done = [];
  const sourceDirs = new Set();
  try {
    for (const plan of plans) {
      if (path.dirname(plan.sourcePath) !== path.dirname(plan.destPath)) sourceDirs.add(path.dirname(plan.sourcePath));
      await moveFile(plan.sourcePath, plan.destPath);
      done.push({ from: plan.sourcePath, to: plan.destPath });
      for (const sub of plan.sidecars) {
        const exists = await fs.lstat(sub.to).then(() => true, error => error.code !== 'ENOENT');
        if (exists) continue;
        await moveFile(sub.from, sub.to);
        done.push(sub);
      }
    }
  } catch (error) {
    for (let i = done.length - 1; i >= 0; i--) {
      await moveFile(done[i].to, done[i].from).catch(() => {});
    }
    throw error;
  }
  for (const dir of sourceDirs) {
    await fs.rmdir(dir).catch(() => {});
  }
}

function migrateUserStateIds(state, idMap) {
  if (!state || typeof state !== 'object' || !idMap.size) return false;
  let changed = false;
  for (const field of ['progress', 'progressTimes', 'markers', 'markerDismissals']) {
    const map = state[field];
    if (!map || typeof map !== 'object') continue;
    for (const [oldId, newId] of idMap) {
      if (!Object.hasOwn(map, oldId)) continue;
      if (!Object.hasOwn(map, newId)) map[newId] = map[oldId];
      delete map[oldId];
      changed = true;
    }
  }
  const editions = state.preferences?.editions;
  if (editions && typeof editions === 'object') {
    for (const [group, picked] of Object.entries(editions)) {
      if (idMap.has(picked)) {
        editions[group] = idMap.get(picked);
        changed = true;
      }
    }
  }
  return changed;
}

module.exports = { containsPath, editionFilename, sanitizeEditionLabel, verifyEditionMerge, findMatchingSidecars, executeEditionMoves, migrateUserStateIds };
