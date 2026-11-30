/**
 * Wen man anschreiben könnte: alle, an die schon einmal gesendet wurde, und
 * alle, von denen Post kam. Wer selbst angeschrieben wurde, zählt mehr als
 * wer nur geschrieben hat — an Newsletter antwortet niemand.
 */

export type Contact = {
  address: string
  name?: string
  /** Wann zuletzt Post hin oder her ging, in Millisekunden. */
  lastAt: number
  /** Zuletzt dorthin gesendet, 0 = nie. */
  lastSentAt: number
}

export type ReceivedMail = { sender: string; senderName?: string; receivedAt: string }
export type SentMail = { to: { address: string; name?: string }[]; cc: { address: string; name?: string }[]; sentAt: string }

const ADDRESS = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
const NO_REPLY = /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounce)/i

export function isAddress(text: string): boolean {
  return /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(text.trim())
}

/** „a@x.de, Max <b@y.de>; c@z.de" → die drei Adressen. */
export function splitAddresses(text: string): string[] {
  return [...new Set((text.match(ADDRESS) ?? []).map((a) => a.toLowerCase()))]
}

function time(iso: string): number {
  const t = Date.parse(iso)
  return Number.isFinite(t) ? t : 0
}

export function buildContacts(
  received: ReceivedMail[],
  sent: SentMail[],
  ownAddresses: Set<string>,
): Contact[] {
  const byAddress = new Map<string, Contact>()
  function note(address: string, name: string | undefined, at: number, wasSent: boolean) {
    const key = address.trim().toLowerCase()
    if (!isAddress(key) || ownAddresses.has(key) || NO_REPLY.test(key)) return
    const known = byAddress.get(key)
    const cleanName = name?.trim() && name.trim().toLowerCase() !== key ? name.trim() : undefined
    byAddress.set(key, {
      address: key,
      name: known?.name ?? cleanName,
      lastAt: Math.max(known?.lastAt ?? 0, at),
      lastSentAt: wasSent ? Math.max(known?.lastSentAt ?? 0, at) : (known?.lastSentAt ?? 0),
    })
  }
  for (const m of received) note(m.sender, m.senderName, time(m.receivedAt), false)
  for (const m of sent) {
    for (const a of [...m.to, ...m.cc]) note(a.address, a.name, time(m.sentAt), true)
  }
  return [...byAddress.values()]
}

/** Zuletzt angeschrieben, neueste zuerst. */
export function recentRecipients(contacts: Contact[], limit: number): Contact[] {
  return contacts
    .filter((c) => c.lastSentAt > 0)
    .sort((a, b) => b.lastSentAt - a.lastSentAt)
    .slice(0, limit)
}

/**
 * Passende Kontakte zum Getippten: Treffer am Anfang von Name oder Adresse
 * vor Treffern mittendrin, Angeschriebene vor bloßen Absendern, dann die
 * jüngsten zuerst.
 */
export function matchContacts(contacts: Contact[], query: string, limit: number): Contact[] {
  const q = query.trim().toLowerCase()
  if (q === '') return []
  const scored: { c: Contact; score: number }[] = []
  for (const c of contacts) {
    const name = (c.name ?? '').toLowerCase()
    const starts = c.address.startsWith(q) || name.startsWith(q) || name.split(/\s+/).some((w) => w.startsWith(q))
    const contains = starts || c.address.includes(q) || name.includes(q)
    if (!contains) continue
    scored.push({ c, score: (starts ? 2 : 0) + (c.lastSentAt > 0 ? 1 : 0) })
  }
  return scored
    .sort((a, b) => b.score - a.score || b.c.lastAt - a.c.lastAt)
    .slice(0, limit)
    .map((s) => s.c)
}
