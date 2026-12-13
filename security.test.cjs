const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');
const { withPrivateInboxes } = require('./scripts/private-inbox-rules.cjs');
const load = (name, require, fetch, env = {}) => {
  const module = { exports: {} };
  runInNewContext(ts.transpileModule(readFileSync(`${__dirname}/server/${name}.ts`, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, {
    module, exports: module.exports, require, fetch, URL, AbortSignal, Buffer,
    process: { env: { FIREBASE_PROJECT_ID: 'test', VITE_FIREBASE_API_KEY: 'public-test-key', EMAILPROXY_URL: 'https://proxy.example.test', EMAILPROXY_KEY: 'dummy', ...env } }, console,
  });
  return module.exports;
};
function fixture(claims, account = { localId: 'u1', validSince: '100' }) {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return { ok: true, json: async () => ({ users: [account] }), text: async () => '{"ok":true}' };
  };
  const jose = { createRemoteJWKSet: () => ({}), jwtVerify: async () => ({ payload: { sub: 'u1', auth_time: 100, ...claims } }) };
  const mailbox = load('mailboxes', name => { assert.equal(name, 'jose'); return jose; }, fetch);
  return { mailbox, calls, fetch };
}
const req = (method = 'POST') => ({ method, headers: { authorization: 'Bearer dummy.jwt.token' } });
test('widerrufene und deaktivierte Konten kommen nicht durch', async () => {
  for (const account of [{ localId: 'u1', validSince: '101' }, { localId: 'u1', validSince: '100', disabled: true }, { localId: 'u2', validSince: '0' }, { localId: 'u1' }]) {
    assert.equal((await fixture({}, account).mailbox.requireFirebaseAuth(req())).status, 401);
  }
});
test('Schreibsperre erlaubt nur Lesen', async () => {
  const { mailbox } = fixture({ ro: true });
  assert.equal((await mailbox.requireFirebaseAuth(req('GET'))).ok, true);
  assert.equal((await mailbox.requireFirebaseAuth(req())).status, 403);
});
test('Post braucht eine gueltige Betriebsrolle und ein gebuchtes Modul', () => {
  const { mailbox } = fixture({});
  for (const claims of [{ t: '../fremd' }, { t: 'firma', r: 'field', m: { p: 3 } }, { t: 'firma', r: 'owner', m: {} }]) assert.equal(mailbox.resolveSubject('u1', claims).ok, false);
  assert.equal(mailbox.resolveSubject('u1', { t: 'firma', r: 'owner', m: { p: 2 } }).subject, 't:firma');
  assert.equal(mailbox.resolveSubject('u1', {}).subject, 'u1');
});
test('jede Buero-Person hat einen privaten Posteingang mit einem Postfach', () => {
  const { mailbox } = fixture({});
  const office = { t: 'firma', r: 'office', m: { p: 1 } };
  assert.deepEqual(JSON.parse(JSON.stringify(mailbox.resolveSubject('u1', office, 'private'))), { ok: true, subject: 't:firma.u1', limit: 1, tierName: null });
  for (const claims of [{ t: 'firma', r: 'field', m: { p: 3 } }, { t: 'firma', r: 'owner', m: {} }]) assert.equal(mailbox.resolveSubject('u1', claims, 'private').ok, false);
  assert.equal(mailbox.resolveSubject('u.1', office, 'private').ok, false);
  assert.equal(mailbox.inboxFrom({ query: { inbox: 'private' } }), 'private');
  assert.equal(mailbox.inboxFrom({ query: { inbox: 't:fremd' } }), 'team');
});
test('Versand aus dem privaten Posteingang handelt nur fuer die angemeldete Person', async () => {
  const { mailbox, fetch, calls } = fixture({ t: 'firma', r: 'office', m: { p: 2 } });
  const handler = load('send-mail', name => name === './mailboxes.js' ? mailbox : require(name), fetch).default;
  const response = { setHeader() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await handler({ ...req(), query: { inbox: 'private' }, body: { to: 'customer@example.test', subject: 'Test', text: 'Test', mailboxId: 'privat', onBehalfOf: 't:firma.u2' } }, response);
  assert.equal(response.code, 200);
  assert.equal(calls.find(call => call.url.endsWith('/api/send')).body.onBehalfOf, 't:firma.u1');
});
test('privaten Posteingang liest und schreibt nur die Person selbst', () => {
  const rules = JSON.parse(readFileSync(`${__dirname}/database.rules.json`, 'utf8'));
  assert.deepEqual(rules, withPrivateInboxes(rules), 'node scripts/private-inbox-rules.cjs ausfuehren');
  let count = 0;
  (function walk(node) { for (const [key, rule] of Object.entries(node)) {
    if (key !== '.read' && key !== '.write') { if (rule && typeof rule === 'object' && !Array.isArray(rule)) walk(rule); continue; }
    count++;
    const allowed = uid => [false, true].some(exists => runInNewContext(rule, {
      $tenantId: 'firma', $uid: 'anna', auth: { uid, token: { t: 'firma', r: 'office', m: { p: 1 } } }, data: { exists: () => false }, newData: { exists: () => exists },
    }));
    assert.equal(allowed('anna'), true, rule);
    assert.equal(allowed('kollege'), false, rule);
  } })(rules.rules.privateInboxes);
  assert.ok(count > 10);
});
test('Versand uebergibt ausschliesslich den geprueften Betrieb an den Proxy', async () => {
  const { mailbox, fetch, calls } = fixture({ t: 'firma', r: 'office', m: { p: 2 } });
  const handler = load('send-mail', name => name === './mailboxes.js' ? mailbox : require(name), fetch).default;
  const response = { setHeader() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await handler({ ...req(), body: { to: 'customer@example.test', subject: 'Test', text: 'Test', mailboxId: 'inbox', onBehalfOf: 't:fremd' } }, response);
  assert.equal(response.code, 200);
  assert.equal(calls.find(call => call.url.endsWith('/api/send')).body.onBehalfOf, 't:firma');
});
test('Versand uebergibt mehrere Empfaenger als Liste an den Proxy', async () => {
  const { mailbox, fetch, calls } = fixture({ t: 'firma', r: 'office', m: { p: 2 } });
  const handler = load('send-mail', name => name === './mailboxes.js' ? mailbox : require(name), fetch).default;
  const response = { setHeader() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await handler({ ...req(), body: { to: 'brigitte@example.test, janine@example.test', subject: 'hansefit', body: 'Anbei', mailboxId: 'inbox' } }, response);
  assert.equal(response.code, 200);
  assert.deepEqual(calls.find(call => call.url.endsWith('/api/send')).body.to, ['brigitte@example.test', 'janine@example.test']);
});
test('oeffentliche Schnittstellenbeschreibung verrät keine Postfach- oder Empfaengerdaten', async () => {
  const { mailbox, fetch } = fixture({});
  const agent = { id: 'vertraulicher-agent', key: 'synthetic-test-agent-key-at-least-24', uid: 'u1', mailbox: 'vertrauliches-postfach', allowedTo: ['privat@example.test'] };
  const handler = load('send-mail', name => name === './mailboxes.js' ? mailbox : require(name), fetch, { HABMAIL_AGENT_KEYS: JSON.stringify([agent]) }).default;
  const response = { setHeader() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await handler({ method: 'GET', headers: {} }, response);
  assert.equal(response.code, 200);
  assert.equal(response.body.auth.agent.configured, true);
  const text = JSON.stringify(response.body);
  for (const privateValue of [agent.id, agent.key, agent.mailbox, agent.allowedTo[0]]) assert.equal(text.includes(privateValue), false);
});
test('jede schreibbare Betriebsregel verweigert ro', () => {
  const rules = JSON.parse(readFileSync(`${__dirname}/database.rules.json`, 'utf8')).rules.tenants;
  let count = 0;
  function walk(value) { for (const [key, next] of Object.entries(value)) if (key === '.write' && typeof next === 'string') {
    count++;
    for (const exists of [false, true]) {
      const context = { $tenantId: 'firma', auth: { uid: 'u1', token: { t: 'firma', r: 'owner', m: { p: 3 }, ro: true } }, data: { exists: () => false }, newData: { exists: () => exists } };
      assert.equal(runInNewContext(next, context), false);
      context.auth.token.ro = false;
      if (runInNewContext(next, context)) break;
      assert.equal(exists, false, 'Die normale Schreiboperation muss erreichbar bleiben.');
    }
  } else if (next && typeof next === 'object') walk(next); }
  walk(rules); assert.ok(count > 0);
});
