const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { runInNewContext } = require('node:vm')
const ts = require('typescript')

function load(file, modules = {}) {
  const loaded = { exports: {} }
  runInNewContext(
    ts.transpileModule(readFileSync(`${__dirname}/${file}`, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    { module: loaded, exports: loaded.exports, require: (id) => modules[id], Date, Number, String },
  )
  return loaded.exports
}

const dayStart = load('dayStart.ts', {
  './inboxTabs': load('inboxTabs.ts'),
})
// Objekte aus dem vm-Kontext haben fremde Prototypen — für deepEqual glätten.
const planDayStart = (...a) => JSON.parse(JSON.stringify(dayStart.planDayStart(...a)))
const { isCarriedOver, dayKey } = dayStart

// Montag, 30. November 2026, 8:00 Ortszeit
const now = new Date(2026, 10, 30, 8, 0).getTime()
const at = (day, hour = 10) => new Date(2026, 10, day, hour, 0).toISOString()

function thread(id, { day, read = false, category = 'anfrage', folderId, suggested } = {}) {
  const row = {
    id,
    subject: id,
    receivedAt: at(day),
    categoryId: category,
    userRead: read,
    ...(folderId ? { folderId } : {}),
    ...(suggested ? { suggestedFolder: suggested } : {}),
  }
  return { key: id, membersAsc: [row], membersDesc: [row] }
}

const folders = [
  { id: 'f-kunden', name: 'Kunden', parentId: null },
  { id: 'f-arch', name: 'Archiv', parentId: null },
]

test('was heute kam, bleibt stehen — gelesen oder nicht', () => {
  const plan = planDayStart([thread('a', { day: 30, read: true }), thread('b', { day: 30 })], folders, now)
  assert.deepEqual(plan, [])
})

test('Gelesenes von gestern geht in den vorgeschlagenen Ordner', () => {
  const plan = planDayStart(
    [thread('a', { day: 29, read: true, suggested: { id: 'f-kunden', name: 'Kunden' } })],
    folders,
    now,
  )
  assert.deepEqual(plan, [{ rowIds: ['a'], folderId: 'f-kunden' }])
})

test('ein gelöschter Vorschlag wird über den Namen gefunden, sonst Sammelordner', () => {
  const plan = planDayStart(
    [
      thread('a', { day: 29, read: true, suggested: { id: 'weg', name: 'kunden ' } }),
      thread('b', { day: 29, read: true, suggested: { id: 'weg', name: 'Lieferanten' } }),
      thread('c', { day: 29, read: true }),
    ],
    folders,
    now,
  )
  assert.deepEqual(plan.map((m) => m.folderId), ['f-kunden', null, null])
})

test('wichtiges Ungelesenes vom Wochenende bleibt mit Hinweis stehen', () => {
  const sat = thread('a', { day: 28, category: 'rechnung' })
  assert.deepEqual(planDayStart([sat], folders, now), [])
  assert.equal(isCarriedOver(sat, now), true)
})

test('ungelesene Werbung und zu alte Mails werden trotzdem abgelegt', () => {
  const plan = planDayStart(
    [thread('ad', { day: 29, category: 'newsletter' }), thread('old', { day: 20 })],
    folders,
    now,
  )
  assert.deepEqual(plan.map((m) => m.rowIds[0]), ['ad', 'old'])
})

test('was schon in einem Ordner liegt, rührt das Aufräumen nicht an', () => {
  assert.deepEqual(planDayStart([thread('a', { day: 1, read: true, folderId: 'f-kunden' })], folders, now), [])
})

test('der Tag wird in Ortszeit gemerkt', () => {
  assert.equal(dayKey(new Date(2026, 10, 30, 0, 5).getTime()), '2026-11-30')
})

test('Begrüßung: Name aus dem Profil, sonst Vorname aus der Adresse, nie ein Sammelpostfach', () => {
  const { greetingName } = dayStart
  assert.equal(greetingName('Timo Reislöhner', 'info@fliesen-reisloehner.de'), 'Timo')
  assert.equal(greetingName(null, 'christof@laufferbau.de'), 'Christof')
  assert.equal(greetingName('', 'max.mustermann@firma.de'), 'Max')
  assert.equal(greetingName(null, 'info@fliesen-reisloehner.de'), null)
  assert.equal(greetingName(undefined, 'Buero@firma.de'), null)
  assert.equal(greetingName(null, 'k2@firma.de'), null)
  assert.equal(greetingName(null, null), null)
})
