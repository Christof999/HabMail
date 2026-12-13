import { apiUrl } from './backend'
import type { Inbox } from './owner'
/** `new` = frei verfasst, ohne Bezug auf eine vorhandene Mail. */
export type SendMailComposeKind = 'reply' | 'forward' | 'new'

export type SendMailPayload = {
  kind: SendMailComposeKind
  to: string
  subject: string
  body: string
  /** Aus welchem Postfach verschickt wird — vorbelegt mit dem der Mail. */
  mailboxId: string
  /** Dateien zum Mitschicken, schon Base64-kodiert. */
  attachments?: { filename: string; contentType: string; contentBase64: string }[]
  /**
   * Das Bild der Signatur. Der Server baut daraus eine HTML-Fassung und hängt
   * es als eingebettetes Bild an — als data:-Adresse würden Gmail und Outlook
   * es entfernen.
   */
  signatureImage?: {
    contentType: string
    contentBase64: string
    /** Über dem Text wie ein Briefkopf, oder darunter hinter der Signatur. */
    placement: 'above' | 'below'
    align: 'left' | 'center' | 'right'
    /** Anzeigebreite in Pixeln. */
    width: number
  }
  /** true = der Server baut die Mail nur zusammen und verschickt nichts. */
  dryRun?: boolean
  /** Der zitierte Originaltext. Bei einer neuen Mail leer. */
  context: {
    originalFrom: string
    originalSubject: string
    originalBody: string
  }
}

export function reSubject(subject: string): string {
  const t = subject.trim()
  if (/^re:\s*/i.test(t)) return t.slice(0, 500)
  return `Re: ${t || '(Ohne Betreff)'}`.slice(0, 500)
}

export function fwdSubject(subject: string): string {
  const t = subject.trim()
  if (/^fwd?:\s*/i.test(t)) return t.slice(0, 500)
  return `Fwd: ${t || '(Ohne Betreff)'}`.slice(0, 500)
}

export function sendMailApiUrl(inbox: Inbox = 'team'): string {
  return apiUrl(inbox === 'private' ? '/api/send-mail?inbox=private' : '/api/send-mail')
}

/** Was der Server tatsächlich benutzt hat — für die Rückmeldung im Formular. */
export type SendMailResult = {
  mailbox?: string
  from?: string
  /** Die fertige Mail, so wie sie rausging (bzw. bei dryRun rausgegangen wäre). */
  text?: string
  dryRun?: boolean
  /** Message-ID der verschickten Mail — der Schlüssel im Ordner „Gesendet". */
  messageId?: string
}

export async function requestSendMail(
  idToken: string,
  payload: SendMailPayload,
  inbox: Inbox = 'team',
): Promise<SendMailResult> {
  const res = await fetch(sendMailApiUrl(inbox), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(payload),
  })
  const raw = await res.text()
  let data = {} as SendMailResult & { error?: string; hint?: string }
  try {
    data = raw ? (JSON.parse(raw) as typeof data) : {}
  } catch {
    /* Vercel liefert bei Abstürzen manchmal HTML statt JSON */
  }
  if (!res.ok) {
    const parts = [data.error, data.hint].filter(Boolean)
    if (parts.length) {
      throw new Error(parts.join(': '))
    }
    const snippet = raw.replace(/\s+/g, ' ').trim().slice(0, 280)
    throw new Error(
      snippet
        ? `HTTP ${res.status}: ${snippet}`
        : `HTTP ${res.status} (keine Antwort vom Server)`,
    )
  }
  return {
    mailbox: data.mailbox,
    from: data.from,
    text: data.text,
    ...(data.dryRun === true ? { dryRun: true } : {}),
    ...(typeof data.messageId === 'string' ? { messageId: data.messageId } : {}),
  }
}
