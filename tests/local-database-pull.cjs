const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('fs-extra');
const os = require('node:os');
const path = require('node:path');
const {EventEmitter} = require('node:events');

async function run() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pressable-pull-test-'));
  const listeners = {}, calls = [], statuses = [];
  let failImport = false;
  const site = {id: 'test', path: root, paths: {webRoot: root, sql: root}, domain: 'example.local'};
  await fs.ensureDir(path.join(root, 'wp-content'));
  const settings = {mappings: {test: {remoteSiteId: 42, remoteUrl: 'https://example.com', sshUsername: 'fake', sshPassword: 'fake'}}};
  class SSH extends EventEmitter {
    connect() { queueMicrotask(() => this.emit('ready')); return this; }
    exec(command, callback) {
      if (command.includes('wp db export')) assert.ok(command.includes('--hex-blob'));
      const stream = new EventEmitter(); stream.stderr = new EventEmitter();
      callback(null, stream); queueMicrotask(() => stream.emit('close', 0));
    }
    end() {}
  }
  class SFTP {
    async connect() {}
    async end() {}
    async fastGet(remote, local) {
      await fs.writeFile(local, 'CREATE TABLE test (value text) COLLATE=utf8mb3_uca1400_ai_ci;\n');
    }
  }
  const main = {
    getServiceContainer: () => ({cradle: {
      siteData: {getSite: () => site},
      siteProcessManager: {getSiteStatus: () => 'running'},
      siteDatabase: {
        waitForDB: async () => true,
        runQuery: async (selected, sql) => { assert.equal(selected.id, 'test'); assert.equal(sql, 'SHOW COLLATION'); calls.push('query'); return 'utf8_unicode_ci utf8mb4_unicode_ci'; },
      },
      importSQLFile: async (selected, file) => {
        calls.push('import'); assert.equal(selected.id, 'test');
        assert.match(await fs.readFile(file, 'utf8'), /COLLATE=utf8_unicode_ci/);
        if (failImport) throw new Error('test import error');
      },
      wpCli: {run: async (selected, args) => { assert.equal(args[0], 'search-replace'); calls.push('search-replace'); }},
      localLogger: {child: () => ({warn() {}, info() {}})},
    }}),
    UserData: {get: () => settings},
    addIpcAsyncListener: (name, fn) => { listeners[name] = fn; },
    sendIPCEvent: (channel, id, status) => statuses.push(status),
  };
  const module = {exports: {}};
  vm.runInNewContext(await fs.readFile(require.resolve('../lib/main'), 'utf8'), {
    module, exports: module.exports, Buffer, Error, URLSearchParams, process,
    require(name) {
      if (name === '@getflywheel/local') return {Site: class { constructor(record) { Object.assign(this, record); } }};
      if (name === '@getflywheel/local/main') return main;
      if (name === 'os') return {...os, tmpdir: () => root};
      if (name === 'ssh2') return {Client: SSH};
      if (name === 'ssh2-sftp-client') return SFTP;
      if (name === './databaseCompatibility') return require('../lib/databaseCompatibility');
      return require(name);
    },
  });
  try {
    module.exports.default();
    const pull = listeners['pressable-connect-transfer'];
    assert.equal(await pull('test', 'pull', false, true), true);
    assert.deepEqual(calls, ['query', 'import', 'search-replace']);
    assert.equal(statuses.at(-1), 'Pull complete.');
    calls.length = 0; failImport = true;
    await assert.rejects(pull('test', 'pull', false, true), /Database import did not finish/);
    assert.deepEqual(calls, ['query', 'import']);
    assert.equal((await fs.readdir(root)).filter(name => name.startsWith('pressable-connect-')).length, 0);
    console.log('Local database pull checks passed.');
  } finally { await fs.remove(root); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
