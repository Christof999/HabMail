import type { EmailCategory } from './categories'

/**
 * Drei Reiter über dem Posteingang statt neun Kategorie-Knöpfen: Was eine
 * Antwort oder Handgriff braucht, steht vorn. Rechnungen sammeln sich für die
 * Buchhaltung, Werbung fällt nach hinten.
 */
export const INBOX_TABS = ['wichtig', 'rechnungen', 'rest'] as const

export type InboxTab = (typeof INBOX_TABS)[number]

export const INBOX_TAB_LABELS: Record<InboxTab, string> = {
  wichtig: 'Wichtig',
  rechnungen: 'Rechnungen',
  rest: 'Rest',
}

const TAB_OF: Record<EmailCategory, InboxTab> = {
  rechnung: 'rechnungen',
  mahnung: 'rechnungen',
  newsletter: 'rest',
  angebot: 'wichtig',
  bestellung: 'wichtig',
  lieferung: 'wichtig',
  anfrage: 'wichtig',
  vertrag: 'wichtig',
  sonstiges: 'wichtig',
}

export function inboxTabOf(category: EmailCategory): InboxTab {
  return TAB_OF[category]
}
