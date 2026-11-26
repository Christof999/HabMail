import type { ReactNode } from 'react'
import { getLocale, tFormat, t } from './i18n'
import { translateText } from './languageSession'
import MailTranslation from './MailTranslation'
import { MailActions } from './MailActions'
import { MailBody } from './MailBody'
import MailAppointments from './MailAppointment'
import { AttachmentList } from './AttachmentList'
import { mailboxLabel } from './mailboxesApi'
import { CATEGORY_LABELS } from './categories'
import { listTime } from './listTime'
import type { EmailThread } from './threading'
import type { EmailRow, SuggestedFolder } from './types'
import type { CalendarEvent } from './calendar'
import type { CalendarDraft } from './CalendarView'

/** „Do., 26. November, 09:41" — oder der Rohtext, wenn er sich nicht lesen lässt. */
function readerTime(receivedAt: string): string {
  const at = Date.parse(receivedAt)
  if (!Number.isFinite(at)) return receivedAt
  return new Date(at).toLocaleString(getLocale(), {
    weekday: 'short',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** Cent-Beträge als „1.234,50 €“ — die Währung kann fehlen. */
function formatAmount(amountCents: number, currency?: string): string {
  const value = amountCents / 100
  try {
    return new Intl.NumberFormat(getLocale(), {
      style: 'currency',
      currency: currency || 'EUR',
    }).format(value)
  } catch {
    // Ungültiger Währungscode aus der KI-Auswertung: lieber die nackte Zahl.
    return `${value.toFixed(2)} ${currency ?? ''}`.trim()
  }
}

function fromLineForRow(row: EmailRow): string {
  return row.senderName && row.sender
    ? `${row.senderName} <${row.sender}>`
    : row.sender || row.senderName || '—'
}

/**
 * Hinweis, wenn eine Mail als „hat Anhang“ markiert ist, zu den Anhängen
 * aber gar nichts in der Datenbank steht — nicht einmal ein Name.
 *
 * Steht dort eine Liste, sagt die bei jeder Datei selbst, warum sie fehlt.
 * Derselbe Satz noch einmal darüber wäre nur doppelt.
 */
function AttachmentMissingDataHint({ row }: { row: EmailRow }) {
  if (!row.hasAttachment) return null
  if ((row.attachments ?? []).length > 0) return null

  return (
    <p className="muted small attachment-nodata">
      <strong>{t("Anhang vorhanden, aber nicht gespeichert.")}</strong>{t(" Zu dieser Mail liegen keine Anhangdaten in der Datenbank. Zum Öffnen bleibt der Weg über das Postfach selbst.")}</p>
  )
}

/** Eine Zeile im Posteingang: wer, worum es geht, wann — und höchstens ein Hinweis. */
export function MailRow({
  thread,
  selected,
  now,
  onOpen,
}: {
  thread: EmailThread
  selected: boolean
  now: number
  onOpen: () => void
}) {
  const head = thread.membersDesc[0]
  const unread = head.userRead !== true
  const count = thread.membersAsc.length
  const received = Date.parse(head.receivedAt)
  const chip =
    head.invoice?.amountCents !== undefined
      ? formatAmount(head.invoice.amountCents, head.invoice.currency)
      : count > 1
        ? String(count)
        : null
  return (
    <button
      type="button"
      className={`mail-row${unread ? ' unread' : ''}${selected ? ' selected' : ''}`}
      aria-current={selected ? 'true' : undefined}
      onClick={onOpen}
    >
      <span className="mail-row-dot" aria-hidden />
      <span className="mail-row-main">
        <span className="mail-row-top">
          <span className="mail-row-from">
            {translateText(head.senderName || head.sender || '—')}
          </span>
          {chip !== null ? (
            <span
              className={`mail-row-chip${head.categoryId === 'mahnung' ? ' warn' : ''}`}
              title={count > 1 && head.invoice?.amountCents === undefined ? tFormat('{0} Nachrichten im Verlauf', count) : undefined}
            >
              {translateText(chip)}
            </span>
          ) : null}
          <span className="mail-row-time">
            {listTime(Number.isFinite(received) ? received : (head.ingestedAt ?? Number.NaN), now, getLocale())}
          </span>
        </span>
        <span className="mail-row-line">
          <span className="mail-row-subject">{translateText(head.subject || '(Ohne Betreff)')}</span>
          {head.summary ? <> – {translateText(head.summary)}</> : null}
        </span>
      </span>
    </button>
  )
}

/** Die offene Unterhaltung, ganz ausgeklappt, rechts neben der Liste. */
export function MailReader({
  thread,
  onMarkInteracted,
  onMarkUnread,
  onRequestDelete,
  onRequestMove,
  onFile,
  fileTarget,
  onReply,
  onForward,
  calendarEvents,
  onOpenCalendar,
  mailHtmlPath,
  composer,
}: {
  thread: EmailThread
  onMarkInteracted: () => void
  onMarkUnread: () => void
  onRequestDelete: () => void
  onRequestMove: () => void
  onFile: () => void
  fileTarget: SuggestedFolder | null
  onReply: () => void
  onForward: () => void
  calendarEvents: CalendarEvent[]
  onOpenCalendar: (draft: CalendarDraft, eventId?: string | null) => void
  mailHtmlPath: string
  composer: ReactNode
}) {
  const head = thread.membersDesc[0]
  const multi = thread.membersAsc.length > 1
  const meta = [
    readerTime(head.receivedAt),
    CATEGORY_LABELS[head.categoryId],
    head.mailboxId ? mailboxLabel(head.mailboxId) : null,
  ].filter(Boolean)

  return (
    <article className="mail-reader">
      <MailActions
        fileTarget={fileTarget}
        filed={Boolean(head.folderId)}
        onReply={() => {
          onMarkInteracted()
          onReply()
        }}
        onForward={() => {
          onMarkInteracted()
          onForward()
        }}
        onFile={onFile}
        onMove={onRequestMove}
        onMarkUnread={onMarkUnread}
        onDelete={onRequestDelete}
      />
      <header className="mail-reader-head">
        <h2>{translateText(head.subject || '(Ohne Betreff)')}</h2>
        <p className="mail-reader-meta">
          <span className="email-from-line">{translateText(fromLineForRow(head))}</span>
          {meta.map((m) => (
            <span key={m}> · {translateText(m)}</span>
          ))}
        </p>
      </header>
      {head.summary ? (
        <section className="mail-summary" aria-label={t('Kurz gesagt')}>
          <p className="mail-summary-label">{t('Kurz gesagt')}</p>
          <p className="mail-summary-text">{translateText(head.summary)}</p>
          {/* Woher die Zusammenfassung stammt. Ohne das bleibt es Vertrauenssache,
              ob sie den Beleg kennt oder nur den Mailtext — und genau das ist die
              Frage, wenn im Text bloß „anbei unsere Rechnung" steht. */}
          {head.hasAttachment && head.attachmentsAnalyzed !== undefined ? (
            <p className="muted small summary-source">
              {translateText(head.attachmentsAnalyzed > 0
                ? head.attachmentsAnalyzed === 1
                  ? t("Zusammenfassung samt einem Anhang")
                  : tFormat("Zusammenfassung samt {0} Anhängen", head.attachmentsAnalyzed)
                : t("Zusammenfassung nur aus dem Mailtext — kein Anhang war lesbar."))}
            </p>
          ) : null}
        </section>
      ) : null}
      <MailAppointments
        rows={thread.membersDesc}
        events={calendarEvents}
        onOpen={(eventId, draft) => onOpenCalendar(draft, eventId)}
      />
        <div className="body-block">
          {multi ? (
            <>
              <h3>{t("Verlauf (")}{translateText(thread.membersAsc.length)}{t(" Nachrichten)")}</h3>
              <p className="muted small thread-hint">{t("Zusammengefasst nach gleichem Kernthema im Betreff (ohne Re:/Fwd:/AW: usw.).")}</p>
              <ol className="thread-timeline">
                {thread.membersDesc.map((r) => {
                  const fl = fromLineForRow(r)
                  return (
                    <li key={r.id} className="thread-msg">
                      <div className="thread-msg-head">
                        <strong className="email-from-line">{translateText(fl)}</strong>
                        <span className="muted small">
                          {translateText(r.receivedAt ? readerTime(r.receivedAt) : '—')}
                        </span>
                      </div>
                      {r.subject && r.subject !== head.subject ? (
                        <p className="thread-msg-subject muted small">
                          {translateText(r.subject)}
                        </p>
                      ) : null}
                      {r.summary ? (
                        <p className="thread-msg-summary small">{translateText(r.summary)}</p>
                      ) : null}
                      <MailTranslation key={r.id} subject={r.subject} text={r.originalBody || ''} />
                      <MailBody row={r} htmlRoot={mailHtmlPath} />
                      <AttachmentMissingDataHint row={r} />
                      <AttachmentList
                        attachments={r.attachments ?? []}
                        idPrefix={r.id}
                        heading={t("Anhänge")}
                        titleTag="h4"
                      />
                    </li>
                  )
                })}
              </ol>
            </>
          ) : (
            <>
              <MailTranslation subject={head.subject} text={head.originalBody || ''} />
              <MailBody row={head} htmlRoot={mailHtmlPath} />
              <AttachmentMissingDataHint row={head} />
              <AttachmentList
                attachments={head.attachments ?? []}
                idPrefix={head.id}
                heading={t("Anhänge")}
                titleTag="h3"
              />
            </>
          )}
        </div>
      {composer}
    </article>
  )
}
