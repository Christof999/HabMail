const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { runInNewContext } = require('node:vm')
const ts = require('typescript')

const loaded = { exports: {} }
runInNewContext(
  ts.transpileModule(readFileSync(`${__dirname}/inboxTabs.ts`, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText,
  { module: loaded, exports: loaded.exports },
)
const { inboxTabOf } = loaded.exports

test('Rechnungen und Mahnungen landen unter „Rechnungen"', () => {
  assert.equal(inboxTabOf('rechnung'), 'rechnungen')
  assert.equal(inboxTabOf('mahnung'), 'rechnungen')
})

test('Newsletter fällt nach hinten, Kundenanfragen bleiben vorn', () => {
  assert.equal(inboxTabOf('newsletter'), 'rest')
  assert.equal(inboxTabOf('anfrage'), 'wichtig')
  assert.equal(inboxTabOf('angebot'), 'wichtig')
})

test('was die KI nicht zuordnen konnte, geht nicht verloren', () => {
  assert.equal(inboxTabOf('sonstiges'), 'wichtig')
})
