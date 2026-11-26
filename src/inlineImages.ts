/**
 * Bilder, die eine HTML-Mail über `cid:` aus ihren eigenen Anhängen einbindet —
 * Logos in Signaturen, eingefügte Fotos. Der Browser kann `cid:` nicht
 * auflösen; das übernimmt HabMail und setzt den Anhang direkt ein.
 */

/** Was hinter `cid:` steht, ohne spitze Klammern und URL-Kodierung. */
function normalizeCid(raw: string): string {
  let value = raw.trim().replace(/^<|>$/g, '')
  try {
    value = decodeURIComponent(value)
  } catch {
    // Kaputte Kodierung: dann eben roh vergleichen.
  }
  return value.toLowerCase()
}

const CID_SRC = /(\bsrc\s*=\s*["']?)cid:([^"'\s>]+)/gi

/** Alle Content-IDs, die das HTML als Bildquelle benutzt. */
export function cidReferences(html: string): string[] {
  const found = new Set<string>()
  for (const match of html.matchAll(CID_SRC)) found.add(normalizeCid(match[2]))
  return [...found]
}

type CidCandidate = { filename?: string; contentId?: string; mimeType?: string }

function isImage(a: CidCandidate): boolean {
  if ((a.mimeType ?? '').toLowerCase().startsWith('image/')) return true
  return /\.(png|jpe?g|gif|webp|bmp)$/i.test(a.filename ?? '')
}

/**
 * Welche Content-ID zu welchem Anhang gehört (Index in `attachments`).
 *
 * Erst eindeutig über Content-ID oder Dateinamen. Was dann noch offen ist —
 * Apple Mail und Gmail vergeben Kennungen, die mit dem Namen nichts zu tun
 * haben —, wird der Reihe nach den übrigen Bildanhängen zugeordnet, aber nur
 * wenn die Zahl genau aufgeht. Mailprogramme legen eingebettete Bilder in der
 * Reihenfolge ab, in der sie im Text stehen; geht die Zahl nicht auf, wäre
 * es Raten.
 */
export function resolveCids(cids: readonly string[], attachments: readonly CidCandidate[]): Map<string, number> {
  const resolved = new Map<string, number>()
  const open: string[] = []
  for (const cid of cids) {
    const index = attachmentIndexForCid(cid, attachments)
    if (index === -1) open.push(normalizeCid(cid))
    else resolved.set(normalizeCid(cid), index)
  }
  if (open.length === 0) return resolved
  const used = new Set(resolved.values())
  const spare = attachments
    .map((a, index) => ({ a, index }))
    .filter(({ a, index }) => !used.has(index) && a.contentId === undefined && isImage(a))
  if (spare.length !== open.length) return resolved
  open.forEach((cid, i) => resolved.set(cid, spare[i].index))
  return resolved
}

/**
 * Der Anhang zu einer Content-ID. Zuerst über die Content-ID selbst; fehlt
 * sie (ältere Mails), über den Dateinamen. Outlook benennt beides gleich:
 * `cid:image001.png@01DD7CFB.0BAB3CB0` gehört zu `image001.png`.
 */
export function attachmentIndexForCid(cid: string, attachments: readonly CidCandidate[]): number {
  const wanted = normalizeCid(cid)
  const byId = attachments.findIndex(
    (a) => typeof a.contentId === 'string' && normalizeCid(a.contentId) === wanted,
  )
  if (byId !== -1) return byId
  const name = (a: CidCandidate) => (a.filename ?? '').trim().toLowerCase()
  const exact = attachments.findIndex((a) => name(a) !== '' && name(a) === wanted)
  if (exact !== -1) return exact
  const beforeAt = wanted.split('@')[0]
  if (beforeAt === wanted) return -1
  return attachments.findIndex((a) => name(a) !== '' && name(a) === beforeAt)
}

/** Ersetzt jede `cid:`-Quelle, für die es eine Adresse gibt. */
export function replaceCidSources(html: string, urls: ReadonlyMap<string, string>): string {
  if (urls.size === 0) return html
  return html.replace(CID_SRC, (match, prefix: string, raw: string) => {
    const url = urls.get(normalizeCid(raw))
    return url === undefined ? match : `${prefix}${url}`
  })
}
