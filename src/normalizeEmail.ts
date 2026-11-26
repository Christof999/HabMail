import { normalizeCategory, periodFromDate } from './categories'
import type { EmailAttachment, EmailRow, InvoiceDetails, MailAppointment, SuggestedFolder } from './types'

function pickStr(o: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = o[k]
    if (v != null && String(v).trim() !== '') return String(v)
  }
  return ''
}

function pickBool(o: Record<string, unknown>, keys: string[]): boolean | undefined {
  for (const k of keys) {
    const v = o[k]
    if (typeof v === 'boolean') return v
  }
  return undefined
}

/** data:image/png;base64,xxxx → xxxx */
function stripDataUrlBase64(s: string): string {
  const t = s.trim()
  const m = t.match(/^data:[^;]+;base64,(.+)$/i)
  return m ? m[1].trim() : t.replace(/\s/g, '')
}

/** n8n Binary-Modus „filesystem“: nur Referenz, keine echten Bytes im JSON */
const N8N_BINARY_REF = /^(filesystem-v2|filesystem|database)$/i

/**
 * Echte Base64-Nutzlast (kein n8n-Platzhalter, typische Zeichen).
 * Sehr kurze Strings gelten als ungültig (kein sinnvoller Anhang).
 */
function looksLikeRealBase64Payload(s: string): boolean {
  const t = s.replace(/\s/g, '')
  if (t.length < 32) return false
  if (N8N_BINARY_REF.test(t)) return false
  return /^[A-Za-z0-9+/]+=*$/.test(t)
}

function pickBase64Payload(x: Record<string, unknown>): string {
  const candidates = [
    x.dataBase64,
    x.data_base64,
    x.base64,
    x.contentBase64,
    x.content_base64,
    x.inhalt_base64,
    /** n8n / allgemein */
    x.data,
    x.content,
    x.binary,
    /** manchmal verschachtelt */
    typeof x.file === 'object' && x.file !== null
      ? (x.file as Record<string, unknown>).data
      : undefined,
  ]
  for (const v of candidates) {
    if (v == null) continue
    if (typeof v === 'string' && v.trim() !== '') {
      return stripDataUrlBase64(v)
    }
  }
  return ''
}

function pickNumber(o: Record<string, unknown>, keys: string[]): number | undefined {
  for (const k of keys) {
    const v = o[k]
    if (typeof v === 'number' && Number.isFinite(v)) return v
    if (typeof v === 'string' && v.trim() !== '') {
      const parsed = Number(v)
      if (Number.isFinite(parsed)) return parsed
    }
  }
  return undefined
}

/**
 * Rechnungsdaten aus dem Datensatz. Fehlt alles, kommt undefined zurück —
 * ein leeres Objekt würde in der Oberfläche eine Rechnung vortäuschen, zu der
 * nichts bekannt ist.
 */
function parseInvoice(raw: unknown): InvoiceDetails | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const o = raw as Record<string, unknown>

  const invoice: InvoiceDetails = {}
  const invoiceNumber = pickStr(o, ['invoiceNumber', 'rechnungsnummer', 'nummer'])
  if (invoiceNumber) invoice.invoiceNumber = invoiceNumber

  const amountCents = pickNumber(o, ['amountCents', 'betrag_cent'])
  if (amountCents !== undefined) invoice.amountCents = Math.round(amountCents)

  const currency = pickStr(o, ['currency', 'waehrung', 'währung'])
  if (currency) invoice.currency = currency.toUpperCase().slice(0, 3)

  const issuedOn = pickStr(o, ['issuedOn', 'rechnungsdatum', 'datum'])
  if (issuedOn) invoice.issuedOn = issuedOn

  const dueOn = pickStr(o, ['dueOn', 'faelligkeit', 'fällig_am'])
  if (dueOn) invoice.dueOn = dueOn

  const vendor = pickStr(o, ['vendor', 'aussteller', 'lieferant'])
  if (vendor) invoice.vendor = vendor

  const recipient = pickStr(o, ['recipient', 'empfaenger', 'empfänger', 'rechnungsempfaenger'])
  if (recipient) invoice.recipient = recipient

  const paidAt = pickStr(o, ['paidAt', 'bezahlt_am'])
  if (paidAt) invoice.paidAt = paidAt

  const paidTxId = pickStr(o, ['paidTxId'])
  if (paidTxId) invoice.paidTxId = paidTxId

  return Object.keys(invoice).length > 0 ? invoice : undefined
}

function normalizeOneAttachment(x: Record<string, unknown>): EmailAttachment {
  const filename = pickStr(x, [
    'filename',
    'dateiname',
    'fileName',
    'file_name',
    'name',
    'title',
  ])
  const mimeType = pickStr(x, [
    'mimeType',
    'mime_type',
    'mimetype',
    'contentType',
    'content_type',
    'type',
  ])
  let dataBase64 = pickBase64Payload(x)
  if (!dataBase64 && typeof x.binary === 'object' && x.binary !== null) {
    const b = x.binary as Record<string, unknown>
    dataBase64 = pickBase64Payload(b)
  }
  const size = pickNumber(x, ['size', 'groesse', 'größe', 'bytes'])
  const omitted = pickStr(x, ['omitted', 'weggelassen'])
  const dataKey = pickStr(x, ['dataKey'])
  const contentId = pickStr(x, ['contentId', 'cid'])
  return {
    filename,
    mimeType,
    dataBase64,
    ...(dataKey ? { dataKey } : {}),
    ...(size === undefined ? {} : { size }),
    ...(omitted ? { omitted } : {}),
    ...(contentId ? { contentId } : {}),
  }
}

const ATTACHMENT_SHAPE_KEYS =
  /^(filename|dateiname|fileName|dataBase64|data_base64|base64|data|content|mimeType|mimetype)$/i

/**
 * RTDB speichert Arrays manchmal als Objekt { "0": {...}, "1": {...} }.
 * Einzelner Anhang oft als ein Objekt ohne Array.
 */
function coerceToAttachmentRecords(raw: unknown): Record<string, unknown>[] {
  if (raw == null) return []
  if (Array.isArray(raw)) {
    return raw.filter((x) => x != null && typeof x === 'object') as Record<
      string,
      unknown
    >[]
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const o = raw as Record<string, unknown>
    const keys = Object.keys(o)
    if (
      keys.some(
        (k) => ATTACHMENT_SHAPE_KEYS.test(k) || k === 'mime_type' || k === 'content_type',
      )
    ) {
      return [o]
    }
    const vals = Object.values(o).filter(
      (v) => v != null && typeof v === 'object' && !Array.isArray(v),
    ) as Record<string, unknown>[]
    if (vals.length > 0) return vals
  }
  return []
}

/**
 * Anhänge ohne echte Nutzdaten werden verworfen — außer sie sagen selbst,
 * warum der Inhalt fehlt (der Email-Proxy lässt zu große Dateien bewusst
 * weg). Die soll die Oberfläche zeigen können statt sie zu verschlucken.
 */
function parseAttachmentsFromRaw(raw: unknown): EmailAttachment[] | undefined {
  const records = coerceToAttachmentRecords(raw)
  const list = records.map((x) => normalizeOneAttachment(x))
  const usable = list.filter(
    (a) =>
      (a.dataBase64.length > 0 && looksLikeRealBase64Payload(a.dataBase64)) ||
      a.dataKey !== undefined ||
      (a.omitted !== undefined && a.filename.length > 0),
  )
  return usable.length > 0 ? usable : undefined
}

function firstDefinedAttachmentArray(
  o: Record<string, unknown>,
  keys: string[],
): EmailAttachment[] | undefined {
  for (const k of keys) {
    const parsed = parseAttachmentsFromRaw(o[k])
    if (parsed) return parsed
  }
  return undefined
}

function parseSuggestedFolder(raw: unknown): SuggestedFolder | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const { id, name } = raw as Record<string, unknown>
  if (typeof id !== 'string' || typeof name !== 'string') return undefined
  return id.trim() === '' || name.trim() === '' ? undefined : { id, name: name.trim() }
}

/** Unterstützt n8n (deutsch) und ältere Webhook-Felder (englisch). */
export function normalizeEmailEntry(id: string, raw: unknown, attachmentRoot = ''): EmailRow {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>

  const sender = pickStr(o, ['absender', 'sender'])
  const senderName = pickStr(o, ['absender_name', 'senderName', 'sender_name'])
  const subject = pickStr(o, ['betreff', 'subject'])
  const category = pickStr(o, ['kategorie', 'category'])
  const summary = pickStr(o, ['zusammenfassung', 'summary'])
  const originalBody = pickStr(o, ['original_text', 'originalBody'])
  const receivedAt = pickStr(o, ['erhalten_am', 'receivedAt'])
  const status = pickStr(o, ['status'])
  const priority = pickStr(o, ['prioritaet', 'priority', 'priorität'])

  const folderIdStr = pickStr(o, ['folderId', 'mail_folder', 'ordner_id'])

  const userRead =
    typeof o.userRead === 'boolean'
      ? o.userRead
      : typeof o.user_read === 'boolean'
        ? o.user_read
        : undefined

  const ingestedAt =
    typeof o.ingestedAt === 'number' ? o.ingestedAt : undefined

  const attachments =
    firstDefinedAttachmentArray(o, [
      'attachments',
      'anhaenge',
      'anhaenge_liste',
      'attachment',
      'dateianhang',
      'dateianhaenge',
      'files',
      'files_list',
    ])?.map((a) =>
      // Ausgelagerter Inhalt: hier schon den Ort dazuschreiben, damit die
      // Stelle, die ihn später lädt, weder Besitzer noch Mail kennen muss.
      a.dataKey !== undefined && attachmentRoot !== ''
        ? { ...a, dataPath: `${attachmentRoot}/${id}/${a.dataKey}` }
        : a,
    ) ?? undefined

  const attachmentsAnalyzed = pickNumber(o, ['attachmentsAnalyzed'])
  const explicitHat = pickBool(o, ['hat_anhang', 'hasAttachment', 'hatAnhang'])
  const hasAttachment =
    explicitHat === true || Boolean(attachments && attachments.length > 0)

  const mailboxId = pickStr(o, ['mailboxId', 'postfach', 'mailbox'])
  const messageId = pickStr(o, ['messageId', 'message_id'])
  const invoice = parseInvoice(o.invoice ?? o.rechnung)
  const appointment = parseAppointment(o.appointment ?? o.termin)
  const suggestedFolder = parseSuggestedFolder(o.suggestedFolder)

  // Kategorie kommt aus alten Datensätzen als Freitext; categoryId ist die
  // Fassung, nach der gefiltert und archiviert wird.
  const categoryId = normalizeCategory(
    isEmailCategoryField(o) ? o.categoryId : category,
  )

  // Für das Monatsarchiv zählt das Rechnungsdatum, sonst der Eingang.
  const period =
    pickStr(o, ['period', 'zeitraum']) ||
    periodFromDate(invoice?.issuedOn ?? receivedAt) ||
    undefined

  return {
    id,
    sender,
    senderName: senderName || undefined,
    subject,
    category,
    categoryId,
    summary,
    originalBody,
    receivedAt,
    status,
    priority: priority || undefined,
    hasAttachment,
    ...(o.hasHtml === true ? { hasHtml: true } : {}),
    ...(attachmentsAnalyzed === undefined ? {} : { attachmentsAnalyzed }),
    ingestedAt,
    attachments,
    folderId: folderIdStr ? folderIdStr : undefined,
    ...(suggestedFolder === undefined ? {} : { suggestedFolder }),
    userRead,
    mailboxId: mailboxId || undefined,
    messageId: messageId || undefined,
    period,
    invoice,
    ...(appointment === undefined ? {} : { appointment }),
  }
}

/** Termin aus einer Mail — nur, wenn Zeiten und Herkunft tragen. */
function parseAppointment(value: unknown): MailAppointment | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const o = value as Record<string, unknown>
  const title = typeof o.title === 'string' ? o.title.trim() : ''
  if (title === '') return undefined
  if (typeof o.start !== 'number' || typeof o.end !== 'number' || !(o.end > o.start)) return undefined
  const source = o.source === 'einladung' || o.source === 'ki' ? o.source : undefined
  if (source === undefined) return undefined

  const location = typeof o.location === 'string' ? o.location.trim() : ''
  const organizer = typeof o.organizer === 'string' ? o.organizer.trim() : ''
  const uid = typeof o.uid === 'string' ? o.uid.trim() : ''
  return {
    title,
    start: o.start,
    end: o.end,
    allDay: o.allDay === true,
    ...(location === '' ? {} : { location }),
    ...(organizer === '' ? {} : { organizer }),
    ...(uid === '' ? {} : { uid }),
    ...(o.cancelled === true ? { cancelled: true } : {}),
    ...(o.recurring === true ? { recurring: true } : {}),
    source,
  }
}

/** Neu geschriebene Datensätze bringen categoryId schon fertig mit. */
function isEmailCategoryField(o: Record<string, unknown>): boolean {
  return typeof o.categoryId === 'string' && o.categoryId.trim().length > 0
}

/**
 * Knoten, die trotz gleicher Ebene keine Mails sind. Seit die App unter
 * `users/<uid>/emails` lauscht, sollte das nicht mehr vorkommen — der Filter
 * bleibt als Netz für Daten aus der Zeit davor.
 */
const SKIP_ROOT_KEYS = new Set(['mailFolders', 'emails', 'mailboxes'])

function rowHasContent(r: EmailRow): boolean {
  return Boolean(
    r.subject ||
      r.sender ||
      r.summary ||
      r.originalBody ||
      r.category,
  )
}

export function parseEmailsTree(data: unknown, attachmentRoot = ''): EmailRow[] {
  if (!data || typeof data !== 'object') return []
  return Object.entries(data as Record<string, unknown>)
    .filter(([id]) => id.length > 0 && !id.startsWith('.') && !SKIP_ROOT_KEYS.has(id))
    .filter(([, v]) => v !== null && typeof v === 'object')
    .map(([id, v]) => normalizeEmailEntry(id, v, attachmentRoot))
    .filter(rowHasContent)
}
