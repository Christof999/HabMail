import { inboxTabOf } from './inboxTabs'
import type { MailFolder } from './mailFolders'
import type { EmailThread } from './threading'
import type { EmailRow } from './types'

/**
 * Jeder Tag beginnt mit einem leeren Posteingang. Beim ersten Öffnen des
 * Tages wird abgelegt, was von früher noch herumsteht — gelesen oder
 * unwichtig. Stehen bleibt nur, was ungelesen und wichtig ist und höchstens
 * so alt, dass ein Wochenende dazwischen passt. Was älter ist, liegt danach
 * ungelesen in seinem Ordner und zählt dort mit.
 */
export const CARRY_OVER_DAYS = 3

/** Sammelordner für alles, wofür es keinen passenden Ordner gibt. */
export const ARCHIVE_FOLDER_NAME = 'Archiv'

/** Mitternacht des Tages, in dem `at` liegt — Ortszeit des Geräts. */
export function startOfDay(at: number): number {
  const d = new Date(at)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

/** `YYYY-MM-DD` in Ortszeit, um „heute schon aufgeräumt" zu merken. */
export function dayKey(at: number): string {
  const d = new Date(at)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * Wann die Mail geschrieben wurde. Nicht der Abrufzeitpunkt: Beim ersten
 * Einlesen eines Postfachs kämen sonst alte Mails als „heute" herein.
 */
function writtenAt(row: EmailRow): number {
  const t = Date.parse(row.receivedAt)
  if (Number.isFinite(t)) return t
  return row.ingestedAt ?? 0
}

/** Der Tag einer Unterhaltung ist der ihrer neuesten Nachricht. */
export function threadWrittenAt(thread: EmailThread): number {
  return writtenAt(thread.membersDesc[0])
}

function isInInbox(thread: EmailThread): boolean {
  return !thread.membersDesc[0].folderId?.trim()
}

function isUnread(thread: EmailThread): boolean {
  return thread.membersDesc[0].userRead !== true
}

function isImportant(thread: EmailThread): boolean {
  return inboxTabOf(thread.membersDesc[0].categoryId) !== 'rest'
}

/** Bleibt über Nacht im Posteingang stehen — mit Hinweis, weil es noch offen ist. */
export function isCarriedOver(thread: EmailThread, now: number): boolean {
  const today = startOfDay(now)
  const written = threadWrittenAt(thread)
  if (written >= today) return false
  const d = new Date(today)
  const keepFrom = new Date(d.getFullYear(), d.getMonth(), d.getDate() - CARRY_OVER_DAYS).getTime()
  return isUnread(thread) && isImportant(thread) && written >= keepFrom
}

/**
 * Wohin eine Unterhaltung gehört: in den Ordner, den die KI vorgeschlagen
 * hat, wenn es ihn gibt — sonst `null` für den Sammelordner. Anders als
 * „Erledigt" legt das Aufräumen keine neuen Ordner an; es soll über Nacht
 * nicht die Ordnerleiste umbauen.
 */
function folderFor(thread: EmailThread, folders: MailFolder[]): string | null {
  const suggested = thread.membersDesc.find((r) => r.suggestedFolder)?.suggestedFolder
  if (suggested === undefined) return null
  if (folders.some((f) => f.id === suggested.id)) return suggested.id
  const name = suggested.name.trim().toLowerCase()
  return folders.find((f) => f.name.trim().toLowerCase() === name)?.id ?? null
}

export type DayStartMove = {
  rowIds: string[]
  /** `null` = Sammelordner. */
  folderId: string | null
}

export function planDayStart(
  threads: EmailThread[],
  folders: MailFolder[],
  now: number,
): DayStartMove[] {
  const today = startOfDay(now)
  return threads
    .filter((th) => isInInbox(th) && threadWrittenAt(th) < today && !isCarriedOver(th, now))
    .map((th) => ({ rowIds: th.membersAsc.map((r) => r.id), folderId: folderFor(th, folders) }))
}

export function findArchiveFolder(folders: MailFolder[]): MailFolder | undefined {
  const name = ARCHIVE_FOLDER_NAME.toLowerCase()
  return folders.find((f) => f.parentId === null && f.name.trim().toLowerCase() === name)
}

/** Adressen, die zu einem Büro gehören statt zu einem Menschen. */
const SHARED_MAILBOXES = new Set([
  'admin', 'buchhaltung', 'buero', 'büro', 'hallo', 'hello', 'info', 'kontakt', 'mail',
  'office', 'post', 'rechnung', 'service', 'support', 'team', 'verwaltung',
])

/**
 * Wie die Begrüßung jemanden anspricht: mit dem hinterlegten Namen, sonst mit
 * dem Vornamen aus der Adresse. Bei „info@…" lieber gar nicht als „Guten
 * Morgen, Info".
 */
export function greetingName(displayName: string | null | undefined, email: string | null | undefined): string | null {
  const fromProfile = displayName?.trim().split(/\s+/)[0] ?? ''
  if (fromProfile !== '') return fromProfile
  const local = (email ?? '').split('@')[0].split(/[._-]/)[0].toLowerCase()
  if (!/^\p{L}{2,}$/u.test(local) || SHARED_MAILBOXES.has(local)) return null
  return local.charAt(0).toUpperCase() + local.slice(1)
}
