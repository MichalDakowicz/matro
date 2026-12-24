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

const schemaOf = db => db.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY type, name').all().map(row => ({ ...row }));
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
  const hash = createHash('sha256').update(JSON.stringify(schemaOf(db)).replace(/\\r/g, '')).digest('hex').slice(0, 16);
  db.close();
  assert.deepEqual([SCHEMA_VERSION, hash], [1, '9b59b6cefaf53738']);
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
