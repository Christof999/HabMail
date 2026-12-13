/**
 * Regeln für den privaten Posteingang (`privateInboxes/{betrieb}/{uid}`).
 *
 * Abgeleitet aus den Regeln des Betriebs: jede Bedingung „Büro dieses Betriebs
 * mit gebuchtem Post“ verlangt dort zusätzlich, dass die Person selbst liest.
 * Wer die Betriebsregeln ändert, ruft danach `node scripts/private-inbox-rules.cjs`
 * auf; security.test.cjs schlägt sonst fehl.
 */
const { readFileSync, writeFileSync } = require('node:fs')

const FILE = `${__dirname}/../database.rules.json`
const TEAM = "auth.token.t === $tenantId && (auth.token.r === 'owner' || auth.token.r === 'office') && auth.token.m.p >= 1"

function privateInboxRules(tenantRules) {
  const access = []
  ;(function walk(node) {
    for (const [key, value] of Object.entries(node)) {
      if (key === '.read' || key === '.write') access.push(value)
      else if (value && typeof value === 'object' && !Array.isArray(value)) walk(value)
    }
  })(tenantRules)
  // Eine Regel ohne die Betriebsbedingung würde privat für alle gelten.
  if (access.some((rule) => !rule.includes(TEAM))) throw new Error('Jede Betriebsregel muss die Büro-Bedingung enthalten.')
  return { $tenantId: { $uid: JSON.parse(JSON.stringify(tenantRules).split(TEAM).join(`${TEAM} && auth.uid === $uid`)) } }
}

function withPrivateInboxes(rules) {
  return { rules: { ...rules.rules, privateInboxes: privateInboxRules(rules.rules.tenants.$tenantId) } }
}

if (require.main === module) {
  writeFileSync(FILE, `${JSON.stringify(withPrivateInboxes(JSON.parse(readFileSync(FILE, 'utf8'))), null, 2)}\n`)
}

module.exports = { withPrivateInboxes }
