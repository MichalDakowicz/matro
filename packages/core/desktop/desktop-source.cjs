const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { candidates } = require('../client/server-address.js');

const UNREACHABLE = "Couldn't reach a Matro server at that address.\nCheck the address and that this device can reach it. A local address like 192.168.1.5:8484 needs the same network as the server.";
function origin(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw Error('Enter the server address without a path, username or password.');
  return url.origin;
}
function loadSource(dir) {
  try { const value = JSON.parse(fs.readFileSync(path.join(dir, 'server.json'), 'utf8')); return { url: origin(value.url), enabled: value.enabled !== false }; }
  catch { return { url: '', enabled: false }; }
}
async function saveSource(dir, value) {
  const file = path.join(dir, 'server.json');
  const data = { url: value.url ? origin(value.url) : '', enabled: value.enabled === true };
  await fsp.mkdir(dir, { recursive: true }); await fsp.writeFile(file + '.tmp', JSON.stringify(data)); await fsp.rename(file + '.tmp', file);
  return data;
}
// Servers used before, newest first. Kept apart from server.json, whose shape stays as it is.
const MAX_SERVERS = 10;
function loadServers(dir) {
  let list = [];
  try { list = JSON.parse(fs.readFileSync(path.join(dir, 'servers.json'), 'utf8')); } catch { /* Nothing saved yet. */ }
  const known = (Array.isArray(list) ? list : []).flatMap(value => { try { return [origin(value)]; } catch { return []; } });
  const { url } = loadSource(dir);
  return [...new Set(url && !known.includes(url) ? [url, ...known] : known)].slice(0, MAX_SERVERS);
}
async function writeServers(dir, list) {
  const file = path.join(dir, 'servers.json');
  await fsp.mkdir(dir, { recursive: true }); await fsp.writeFile(file + '.tmp', JSON.stringify(list)); await fsp.rename(file + '.tmp', file);
}
// One chain for the whole read-modify-write, so a forget and a switch cannot overwrite each other.
let queue = Promise.resolve();
const serial = work => { const next = queue.catch(() => {}).then(work); queue = next; return next; };
const rememberServer = (dir, url) => serial(() => writeServers(dir, [origin(url), ...loadServers(dir).filter(other => other !== origin(url))].slice(0, MAX_SERVERS)));
const forgetServer = (dir, url) => serial(async () => {
  const rest = loadServers(dir).filter(other => other !== url);
  if (loadSource(dir).url === url) await saveSource(dir, { url: '', enabled: false });
  await writeServers(dir, rest);
  return rest;
});
// Cookies belong to a host, not a port, so another saved server on the same host would lose its session too.
const sharesHost = (list, url) => list.some(other => other !== url && new URL(other).hostname === new URL(url).hostname);
async function findServer(input, fetchImpl = fetch) {
  const addresses = candidates(input).map(origin);
  if (!addresses.length) throw Error('Enter your Matro server address.');
  for (const address of addresses) {
    try {
      const response = await fetchImpl(address + '/api/status', { redirect: 'error', signal: AbortSignal.timeout(8000) });
      const status = response.ok ? await response.json() : null;
      if (status && typeof status.setup === 'boolean') return address;
    } catch {}
  }
  throw Error(UNREACHABLE);
}
function relaunchArgs(argv) {
  return argv.slice(1).filter((value, index, args) => value !== '--server' && value !== '--local' && args[index - 1] !== '--server');
}
module.exports = { UNREACHABLE, sharesHost, origin, loadSource, saveSource, loadServers, rememberServer, forgetServer, findServer, relaunchArgs };
