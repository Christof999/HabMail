const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { runInNewContext } = require('node:vm')
const ts = require('typescript')

function load(file) {
  const loaded = { exports: {} }
  runInNewContext(
    ts.transpileModule(readFileSync(`${__dirname}/${file}`, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    { module: loaded, exports: loaded.exports, decodeURIComponent },
  )
  // Werte aus dem vm-Kontext haben fremde Prototypen; für deepEqual umpacken.
  const toJson = (r) => (Object.prototype.toString.call(r) === '[object Map]' ? Object.fromEntries(r) : r)
  const plain = (fn) => (...args) => JSON.parse(JSON.stringify(toJson(fn(...args))))
  return Object.fromEntries(
    Object.entries(loaded.exports).map(([k, v]) => [k, typeof v === 'function' ? plain(v) : v]),
  )
}
const { linkSegments } = load('mailLinks.ts')
const { cidReferences, attachmentIndexForCid, replaceCidSources } = load('inlineImages.ts')

const links = (text) => linkSegments(text).filter((s) => s.href).map((s) => [s.text, s.href])

test('Outlook-Links: das Wort wird zum Link, die Adresse dahinter verschwindet', () => {
  const segments = linkSegments('Follow us: facebook<http://facebook/> I www.rueko.de<https://www.rueko.de/>')
  assert.deepEqual(
    segments.map((s) => s.text).join(''),
    'Follow us: facebook I www.rueko.de',
  )
  assert.deepEqual(links('Follow us: facebook<http://facebook/>'), [['facebook', 'http://facebook/']])
})

test('„adresse <mailto:adresse%20>" wird ein einziger sauberer Link', () => {
  const segments = linkSegments('v.behrami@rueko.de <mailto:v.behrami@rueko.de%20>\nphone')
  assert.deepEqual(segments, [
    { text: 'v.behrami@rueko.de', href: 'mailto:v.behrami@rueko.de' },
    { text: '\nphone' },
  ])
  assert.deepEqual(links('Mail: <mailto:info@lauffer-bau.de>'), [['info@lauffer-bau.de', 'mailto:info@lauffer-bau.de']])
})

test('freistehende Adressen, Satzzeichen am Ende gehören nicht dazu', () => {
  assert.deepEqual(links('Siehe https://example.de/plan.pdf. Oder www.example.de, danke!'), [
    ['https://example.de/plan.pdf', 'https://example.de/plan.pdf'],
    ['www.example.de', 'https://www.example.de'],
  ])
  assert.equal(linkSegments('Siehe https://example.de/a.').map((s) => s.text).join(''), 'Siehe https://example.de/a.')
})

test('Text ohne Adressen bleibt ein Stück, nichts wird erfunden', () => {
  assert.deepEqual(linkSegments('Gruß aus Fürth, Tel. 0911 477 262-64'), [
    { text: 'Gruß aus Fürth, Tel. 0911 477 262-64' },
  ])
  assert.deepEqual(links('javascript:alert(1) <javascript:alert(1)>'), [])
})

const ATTACHMENTS = [
  { filename: 'image001.png' },
  { filename: 'Vertrag.pdf' },
  { filename: 'logo.png', contentId: '<ABC-123@mail>' },
]

test('Outlook-Inline-Bild findet seinen Anhang über den Dateinamen', () => {
  assert.equal(attachmentIndexForCid('image001.png@01DD7CFB.0BAB3CB0', ATTACHMENTS), 0)
})

test('mit Content-ID gilt die Content-ID, nicht der Name', () => {
  assert.equal(attachmentIndexForCid('abc-123@mail', ATTACHMENTS), 2)
  assert.equal(attachmentIndexForCid('image009.png@x', ATTACHMENTS), -1)
})

test('cid-Quellen im HTML werden gefunden und ersetzt, anderes bleibt', () => {
  const html = '<img src="cid:image001.png@01DD"><img src=\'cid:ABC-123@mail\'><img src="https://x/y.png">'
  assert.deepEqual(cidReferences(html), ['image001.png@01dd', 'abc-123@mail'])
  const out = replaceCidSources(html, new Map([['image001.png@01dd', 'data:image/png;base64,AAA']]))
  assert.match(out, /src="data:image\/png;base64,AAA"/)
  assert.match(out, /src='cid:ABC-123@mail'/)
  assert.match(out, /src="https:\/\/x\/y.png"/)
})

const { resolveCids } = load('inlineImages.ts')

test('Apple-Mail-Kennungen ohne Bezug zum Namen: der Reihe nach, wenn die Zahl aufgeht', () => {
  const attachments = [
    { filename: 'IMG_1234.jpeg', mimeType: 'image/jpeg' },
    { filename: 'Angebot.pdf', mimeType: 'application/pdf' },
    { filename: 'IMG_1235.jpeg', mimeType: 'image/jpeg' },
  ]
  const map = resolveCids(['5A1F-UUID@apple', '77B2-UUID@apple'], attachments)
  assert.deepEqual(Object.entries(map), [['5a1f-uuid@apple', 0], ['77b2-uuid@apple', 2]])
})

test('geht die Zahl nicht auf, wird nicht geraten', () => {
  const attachments = [{ filename: 'a.png', mimeType: 'image/png' }, { filename: 'b.png', mimeType: 'image/png' }]
  assert.deepEqual(Object.entries(resolveCids(['x@y'], attachments)), [])
})

test('Outlook-Namen und Reihenfolge zusammen: der Name gewinnt, der Rest geht auf', () => {
  const attachments = [
    { filename: 'image001.png', mimeType: 'image/png' },
    { filename: 'photo.jpg', mimeType: 'image/jpeg' },
  ]
  const map = resolveCids(['ii_abc', 'image001.png@01DD'], attachments)
  assert.deepEqual(Object.entries(map).sort(), [['ii_abc', 1], ['image001.png@01dd', 0]])
})
