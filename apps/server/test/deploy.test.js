const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'matro-deploy-'));
const COMMIT = 'c'.repeat(40);
process.env.DEPLOY_COMMIT = COMMIT;
process.env.MATRO_MEDIA = path.join(root, 'media');
const { open, SCHEMA_VERSION } = require('../../../packages/core/server/db');
const { createApp } = require('../../../packages/core/server');
const { answerDeploys } = require('../../../packages/core/server/deploy-socket');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

// Without SQLite's own table of used ids, which cannot be dropped again.
const schemaOf = db => db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name <> 'sqlite_sequence' ORDER BY type, name").all().map(row => ({ ...row }));
const hashOf = db => createHash('sha256').update(JSON.stringify(schemaOf(db)).replace(/\\r/g, '')).digest('hex').slice(0, 16);
const versionOf = db => db.prepare('PRAGMA user_version').get().user_version;

// Bug: after going back to an older version it runs on, and writes to, a database that only the newer one understands.
test('a database from a newer Matro is refused and stays as it was', () => {
  const file = path.join(root, 'newer.db');
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, renamed TEXT); INSERT INTO users VALUES (1, 'head'); PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  db.close();
  const before = fs.readFileSync(file);
  assert.throws(() => open(file), /newer Matro \(database version \d+\)/);
  assert.deepEqual(fs.readFileSync(file), before);
});

// Bug: a migration that fails halfway leaves a database that neither version can use, or one that already claims to be upgraded.
test('a failed upgrade leaves an old database as it was, and it upgrades once the cause is gone', () => {
  const file = path.join(root, 'old.db');
  let db = new DatabaseSync(file);
  // Two accounts with one key: the unique index near the end of the upgrade cannot be made.
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, hash TEXT, role TEXT, created INTEGER, account_key TEXT);
    INSERT INTO users VALUES (1, 'head', 'h', 'admin', 0, 'same'), (2, 'viewer', 'h', 'viewer', 0, 'same');`);
  const before = schemaOf(db);
  db.close();
  assert.throws(() => open(file), /UNIQUE/);
  db = new DatabaseSync(file);
  assert.deepEqual(schemaOf(db), before);
  assert.equal(versionOf(db), 0);
  db.exec("UPDATE users SET account_key = 'other' WHERE id = 2");
  db.close();
  db = open(file);
  assert.equal(versionOf(db), SCHEMA_VERSION);
  assert.deepEqual(db.prepare('SELECT username FROM users ORDER BY id').all().map(row => row.username), ['head', 'viewer']);
  db.close();
});

// Bug: somebody changes the schema and forgets SCHEMA_VERSION, so the refusal above never happens.
// When this fails: raise SCHEMA_VERSION in db.js, then put the new version and hash here.
test('a schema change comes with a new SCHEMA_VERSION', () => {
  const db = open(':memory:');
  const hash = hashOf(db);
  db.close();
  assert.deepEqual([SCHEMA_VERSION, hash], [2, '8be70f174ba4671f']);
});

// Bug: a server updated from version 1 has no table for found subtitles, or loses what people had; or gives a deleted upload's id away again.
test('a database from version 1 gains the found subtitles and keeps every row', () => {
  const file = path.join(root, 'version-1.db');
  let db = open(file);
  db.exec(`DROP TABLE found_subtitles; DROP TABLE IF EXISTS subtitle_sequence; PRAGMA user_version = 1;
    INSERT INTO users (id, username, hash, role, created, account_key) VALUES (3, 'head', 'h', 'admin', 1, 'k');
    INSERT INTO folders (id, path, added) VALUES (1, '/media', 1);
    INSERT INTO items (id, folder_id, path, title, group_id, group_title, kind, size, mtime, added) VALUES ('film', 1, '/media/a.mkv', 'A', 'a', 'A', 'movie', 1, 1, 1);
    INSERT INTO user_state (user_id, data, updated) VALUES (3, '{"preferences":{"tracks":{"a":{"off":true}}}}', 1);
    INSERT INTO subtitles (id, item_id, user_id, name, language, vtt, created) VALUES (41, 'film', 3, 'Mine', 'en', 'WEBVTT', 1);`);
  assert.equal(hashOf(db), '9b59b6cefaf53738', 'this is what version 1 made');
  const tables = schemaOf(db).filter(row => row.type === 'table').map(row => row.name);
  const rows = () => tables.map(name => [name, db.prepare(`SELECT * FROM ${name}`).all().map(row => ({ ...row }))]);
  const before = rows();
  db.close();
  db = open(file);
  assert.equal(versionOf(db), 2);
  assert.deepEqual(rows(), before);
  db.exec("INSERT INTO found_subtitles (id, item_id, user_id, name, language, vtt, created) VALUES (1000000001, 'film', 3, 'Found', 'en', 'WEBVTT', 1)");
  // Ids just above 41 may have belonged to uploads deleted before the update.
  const { last_id: last } = db.prepare('SELECT last_id FROM subtitle_sequence').get();
  assert.ok(last >= 1000);
  db.close();
  db = open(file);
  assert.equal(db.prepare('SELECT last_id FROM subtitle_sequence').get().last_id, last, 'a restart does not use ids up');
  // Matro 0.10.1 has no version check: gone back to for a while, it adds uploads the counter does not know.
  db.exec(`INSERT INTO subtitles (id, item_id, name, language, vtt, created) VALUES (${last + 1}, 'film', 'Older Matro', 'en', 'WEBVTT', 1)`);
  db.close();
  db = open(file);
  assert.equal(db.prepare('SELECT last_id FROM subtitle_sequence').get().last_id, last + 1);
  db.close();
});

// Bug: users get in before the check of a new version, and what they write is lost when it is undone; or they stay locked out after it.
test('an unchecked version tells only its commit until the deploy is done', async () => {
  const dataDir = path.join(root, 'data'), marker = path.join(dataDir, 'deploy', 'before');
  fs.mkdirSync(marker, { recursive: true });
  const { server, db } = createApp({ dataDir, watchLibrary: false });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const login = () => fetch(`${url}/api/login`, { method: 'POST', headers: { 'x-matro': '1', 'content-type': 'application/json' }, body: '{"username":"a","password":"b"}' });
  try {
    const version = await fetch(`${url}/version.json`);
    assert.equal(version.status, 200);
    assert.equal(await version.text(), `{"commit":"${COMMIT}"}`);
    assert.equal((await login()).status, 503);
    assert.equal((await fetch(`${url}/api/status`)).status, 503);
    fs.renameSync(marker, path.join(dataDir, 'deploy', 'last'));
    assert.equal((await fetch(`${url}/api/status`)).status, 200);
    assert.equal((await login()).status, 401);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
});

// Bug: a deploy folder of another user, or an old socket that cannot be removed, keeps Matro from starting at all.
test('Matro starts without the socket for deploys when it cannot be made', t => {
  const logged = t.mock.method(console, 'error', () => {});
  const stuck = path.join(root, 'stuck');
  fs.mkdirSync(path.join(stuck, 'deploy', 'in-use.sock'), { recursive: true }); // a folder there cannot be removed either
  const server = answerDeploys(stuck, () => false);
  assert.match(logged.mock.calls[0].arguments[0], /^Deploys cannot ask who is watching/);
  server.close(); // as at the shutdown
});
