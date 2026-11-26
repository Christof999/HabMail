const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { runInNewContext } = require('node:vm')
const ts = require('typescript')

const loaded = { exports: {} }
runInNewContext(
  ts.transpileModule(readFileSync(`${__dirname}/listTime.ts`, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText,
  { module: loaded, exports: loaded.exports, Date, Number, Math },
)
const { listTime } = loaded.exports

// Donnerstag, 26. November 2026, 15:00 Ortszeit
const now = new Date(2026, 10, 26, 15, 0).getTime()

test('heute steht nur die Uhrzeit da', () => {
  assert.equal(listTime(new Date(2026, 10, 26, 9, 41).getTime(), now, 'de-DE'), '09:41')
})

test('gestern heißt „Gestern", auch kurz nach Mitternacht', () => {
  assert.equal(listTime(new Date(2026, 10, 25, 23, 59).getTime(), now, 'de-DE'), 'Gestern')
  assert.equal(listTime(new Date(2026, 10, 25, 0, 5).getTime(), now, 'de-DE'), 'Gestern')
})

test('in dieser Woche der Wochentag, davor das Datum', () => {
  assert.equal(listTime(new Date(2026, 10, 23, 10, 0).getTime(), now, 'de-DE'), 'Mo')
  assert.equal(listTime(new Date(2026, 10, 2, 10, 0).getTime(), now, 'de-DE'), '2. Nov.')
})

test('aus einem anderen Jahr mit Jahreszahl, ohne Zeit gar nichts', () => {
  assert.equal(listTime(new Date(2025, 11, 30).getTime(), now, 'de-DE'), '30. Dez. 2025')
  assert.equal(listTime(Number.NaN, now, 'de-DE'), '')
})
