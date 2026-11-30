const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { runInNewContext } = require('node:vm')
const ts = require('typescript')

const loaded = { exports: {} }
runInNewContext(
  ts.transpileModule(readFileSync(`${__dirname}/contacts.ts`, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText,
  { module: loaded, exports: loaded.exports, Date, Number, Math, Set, Map },
)
const plain = (x) => JSON.parse(JSON.stringify(x))
const c = loaded.exports

const received = [
  { sender: 'Mueller@Kunde.de', senderName: 'Familie Müller', receivedAt: '2026-11-20T10:00:00Z' },
  { sender: 'newsletter@shop.de', senderName: 'Shop', receivedAt: '2026-11-29T10:00:00Z' },
  { sender: 'noreply@bank.de', receivedAt: '2026-11-29T10:00:00Z' },
  { sender: 'info@lauffer-bau.de', receivedAt: '2026-11-29T10:00:00Z' },
]
const sent = [
  { to: [{ address: 'mueller@kunde.de' }], cc: [], sentAt: '2026-11-25T10:00:00Z' },
  { to: [{ address: 'kraus@steuer.de', name: 'Steuerbüro Kraus' }], cc: [], sentAt: '2026-11-28T10:00:00Z' },
]
const contacts = c.buildContacts(received, sent, new Set(['info@lauffer-bau.de']))

test('eigene Postfächer und No-Reply-Adressen sind keine Kontakte', () => {
  const addresses = contacts.map((x) => x.address).sort()
  assert.deepEqual(plain(addresses), ['kraus@steuer.de', 'mueller@kunde.de', 'newsletter@shop.de'])
})

test('dieselbe Adresse in anderer Schreibweise ist ein Kontakt mit Namen', () => {
  const m = contacts.find((x) => x.address === 'mueller@kunde.de')
  assert.equal(m.name, 'Familie Müller')
  assert.equal(m.lastSentAt, Date.parse('2026-11-25T10:00:00Z'))
})

test('zuletzt angeschrieben: nur wer Post bekam, neueste zuerst', () => {
  assert.deepEqual(plain(c.recentRecipients(contacts, 5).map((x) => x.address)), ['kraus@steuer.de', 'mueller@kunde.de'])
})

test('beim Tippen: Namensanfang zählt, Angeschriebene vor Newslettern', () => {
  assert.deepEqual(plain(c.matchContacts(contacts, 'kr', 5).map((x) => x.address)), ['kraus@steuer.de'])
  assert.deepEqual(plain(c.matchContacts(contacts, 'müll', 5).map((x) => x.address)), ['mueller@kunde.de'])
  assert.deepEqual(plain(c.matchContacts(contacts, '.de', 5).map((x) => x.address)), ['kraus@steuer.de', 'mueller@kunde.de', 'newsletter@shop.de'])
})

test('Adressen aus Freitext: Komma, Semikolon, spitze Klammern', () => {
  assert.deepEqual(plain(c.splitAddresses('a@x.de; Max <B@y.de>, a@x.de')), ['a@x.de', 'b@y.de'])
  assert.equal(c.isAddress('max@firma.de'), true)
  assert.equal(c.isAddress('max@firma'), false)
})
