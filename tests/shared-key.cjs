const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const {EventEmitter} = require('node:events');
const {generateKeyPairSync} = require('node:crypto');
const ssh2 = require('ssh2');

async function run() {
  const {privateKey, publicKey} = generateKeyPairSync('rsa', {modulusLength: 2048,
    privateKeyEncoding: {type: 'pkcs1', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'test-passphrase'},
    publicKeyEncoding: {type: 'pkcs1', format: 'pem'},
  });
  let settings = {credentials: {clientId: 'test', clientSecret: 'secret'}, mappings: {}};
  let keyContents = Buffer.from(privateKey);
  let workingUser = 'key-user';
  let networkFailure = false;
  const attempts = [];
  const listeners = {};
  class Client extends EventEmitter {
    connect(options) {
      attempts.push(options);
      queueMicrotask(() => options.username === workingUser && !networkFailure
        ? this.emit('ready') : this.emit('error', new Error(networkFailure ? 'Connection timed out' : 'All configured authentication methods failed')));
      return this;
    }
    exec(command, callback) {
      assert.equal(command, 'true');
      const stream = new EventEmitter(); stream.stderr = new EventEmitter();
      callback(null, stream); queueMicrotask(() => stream.emit('close', 0));
    }
    end() {}
  }
  const https = {request(url, options, callback) {
    const req = new EventEmitter(); req.write = () => {}; req.end = () => queueMicrotask(() => {
      const response = new EventEmitter(); response.statusCode = 200; response.setEncoding = () => {};
      callback(response);
      const body = url.includes('/auth/') ? {access_token: 'token'} : url.endsWith('/ftp')
        ? {data: [{username: 'wrong-user'}, {username: 'key-user'}]} : {data: [{id: 42, url: 'example.com'}]};
      response.emit('data', JSON.stringify(body)); response.emit('end');
    }); return req;
  }};
  const main = {
    getServiceContainer: () => ({cradle: {siteData: {getSite: id => id === 'local' ? {} : null}, localLogger: {child: () => ({warn() {}})}}}),
    UserData: {get: () => structuredClone(settings), set: ({data, encrypted}) => {assert.equal(encrypted, true); settings = structuredClone(data);}},
    addIpcAsyncListener: (name, callback) => {listeners[name] = callback;}, sendIPCEvent() {},
  };
  const module = {exports: {}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../lib/main.js'), 'utf8'), {
    module, exports: module.exports, Error, Buffer, URLSearchParams, process,
    require(name) {
      if (name === '@getflywheel/local') return {};
      if (name === '@getflywheel/local/main') return main;
      if (name === 'fs-extra') return {readdir: async () => [], readFile: async () => keyContents};
      if (name === 'ssh2') return {...ssh2, Client};
      if (name === 'https') return https;
      if (name === './databaseCompatibility') return require('../lib/databaseCompatibility');
      return require(name);
    },
  });
  module.exports.default();
  const saveKey = listeners['pressable-connect-save-key'];
  const link = listeners['pressable-connect-link-site'];
  await assert.rejects(saveKey({path: '/test-key', passphrase: 'wrong'}), /unlock/);
  assert.equal(settings.sshKey, undefined);
  keyContents = Buffer.from(publicKey);
  await assert.rejects(saveKey({path: '/test-key'}), /unlock/);
  keyContents = Buffer.from(privateKey);
  await saveKey({path: '/test-key', passphrase: 'test-passphrase'});
  const mapping = await link('local', 42);
  assert.equal(mapping.sshUsername, 'key-user');
  assert.equal(mapping.authMode, 'key');
  assert.equal(mapping.sshPassword, undefined);
  assert.equal(attempts.length, 2);
  assert.ok(attempts.every(options => options.privateKey && !options.password));
  const summary = await listeners['pressable-connect-settings']();
  assert.equal(summary.hasSshKey, true);
  assert.equal(summary.passphrase, undefined);
  assert.equal(summary.clientSecret, undefined);
  const previous = JSON.stringify(settings.mappings);
  workingUser = 'absent';
  await assert.rejects(link('local', 42), /No SSH user/);
  assert.equal(JSON.stringify(settings.mappings), previous);
  networkFailure = true;
  const count = attempts.length;
  await assert.rejects(link('local', 42), /timed out/);
  assert.equal(attempts.length, count + 1);
  await assert.rejects(link('local', 999), /no longer available/);
  await assert.rejects(link('missing', 42), /Local site not found/);
  console.log('Shared key checks passed.');
}
run().catch(error => {console.error(error); process.exitCode = 1;});
