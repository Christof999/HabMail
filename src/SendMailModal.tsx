import { tFormat, t } from './i18n'
import { inboxOf } from './owner'
import { translateText } from './languageSession'

import type { User } from 'firebase/auth'
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { onValue, ref } from 'firebase/database'
import { getFirebaseDb } from './firebase'
import { mailboxKey, userSentEmailsPath, userSignaturesPath } from './paths'
import type { EmailRow } from './types'
import { listMailboxes, mailboxAddress, mailboxLabel, type Mailbox } from './mailboxesApi'
import { formatBytes } from './attachments'
import {
  EMPTY_SIGNATURE,
  parseSignatures,
  signatureImageSrc,
  type Signature,
} from './signatures'
import {
  fwdSubject,
  reSubject,
  requestSendMail,
  type SendMailComposeKind,
} from './sendMailApi'
import { parseSentTree, recordSentMail, type SentEmailRow } from './sentMail'
import { buildContacts, splitAddresses, type Contact } from './contacts'
import { RecipientField } from './RecipientField'
import { splitMailText } from './mailText'

/**
 * Was gerade geschrieben wird.
 *
 * Antworten und Weiterleiten beziehen sich auf eine vorhandene Mail; eine
 * neue hat keine. Deshalb zwei Formen statt eines optionalen `row` — so kann
 * der Übersetzer nicht durchrutschen lassen, dass irgendwo doch darauf
 * zugegriffen wird.
 */
export type ComposeState =
  | {
      mode: 'new'
      /** Vorbelegte Felder, z.B. aus window.habmail.openCompose(). */
      prefill?: { to?: string; subject?: string; body?: string }
    }
  | { mode: Exclude<SendMailComposeKind, 'new'>; row: EmailRow }

/** Eine ausgewählte Datei, schon zum Versand kodiert. */
type Attached = {
  filename: string
  contentType: string
  contentBase64: string
  bytes: number
}

type Draft = { to: string; subject: string; body: string; signature: string }

/*
 * Entwürfe überleben das Schließen: Esc oder ein Klick daneben soll keinen
 * halb geschriebenen Text kosten. Sie leben nur bis zum Neuladen der Seite.
 */
const drafts = new Map<string, Draft>()

function draftKey(compose: ComposeState): string {
  return compose.mode === 'new' ? 'new' : `${compose.mode}:${compose.row.id}`
}

/** Zusammen so viel wie /api/send-mail annimmt. */
const MAX_ATTACHMENT_TOTAL_BYTES = 3 * 1024 * 1024
const MAX_ATTACHMENTS = 10

/** Bytes zu Base64 — in Blöcken, sonst sprengt eine große Datei den Stapel. */
function toBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(binary)
}

type Props = {
  compose: ComposeState | null
  user: User
  ownerId: string
  /** Der Posteingang — wer geschrieben hat, wird als Empfänger vorgeschlagen. */
  rows: EmailRow[]
  onClose: () => void
  /** Nach erfolgreichem Versand, mit den Empfängern — für die Bestätigung. */
  onSent?: (to: string) => void
  /** Unter der Mail statt als Fenster darüber — die Mail bleibt im Blick. */
  inline?: boolean
}

export function SendMailModal({ compose, user, ownerId, rows, onClose, onSent, inline = false }: Props) {
  const [recipients, setRecipients] = useState<string[]>([])
  /** Getipptes, das noch kein Chip ist — geht beim Senden mit. */
  const [toQuery, setToQuery] = useState('')
  const to = [...recipients, ...splitAddresses(toQuery).filter((a) => !recipients.includes(a))].join(', ')
  const [sent, setSent] = useState<SentEmailRow[]>([])
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [sending, setSending] = useState(false)
  /** Verschickt: Das Fenster zieht sich zurück, bevor es verschwindet. */
  const [departing, setDeparting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** Alle Postfächer des Benutzers — für die Absenderauswahl. */
  const [mailboxes, setMailboxes] = useState<Mailbox[]>([])
  /** Aus welchem Postfach die Mail rausgeht. */
  const [fromId, setFromId] = useState('')
  const [signatures, setSignatures] = useState<Record<string, Signature>>({})
  const [attachments, setAttachments] = useState<Attached[]>([])
  const fileInput = useRef<HTMLInputElement>(null)
  const inlineBox = useRef<HTMLElement>(null)
  const [restored, setRestored] = useState(false)
  /** Zu welchem Entwurf die Felder gerade gehören. */
  const [filledFor, setFilledFor] = useState('')
  const signature = signatures[mailboxKey(fromId)] ?? EMPTY_SIGNATURE
  const appliedSignature = useRef('')

  useEffect(
    () =>
      onValue(ref(getFirebaseDb(), userSignaturesPath(ownerId)), (snap) =>
        setSignatures(parseSignatures(snap.val())),
      ),
    [ownerId],
  )

  // Wen man zuletzt angeschrieben hat — nur solange geschrieben wird.
  const composing = compose !== null
  useEffect(() => {
    if (!composing) return
    return onValue(ref(getFirebaseDb(), userSentEmailsPath(ownerId)), (snap) =>
      setSent(parseSentTree(snap.val())),
    )
  }, [composing, ownerId])

  const ownAddresses = useMemo(
    () => new Set(mailboxes.flatMap((m) => splitAddresses(mailboxAddress(m)))),
    [mailboxes],
  )
  const contacts = useMemo(() => buildContacts(rows, sent, ownAddresses), [rows, sent, ownAddresses])

  /** Wer in der Mail vorkommt, auf die geantwortet oder die weitergeleitet wird. */
  const fromThisMail = useMemo((): Contact[] => {
    if (!compose || compose.mode === 'new') return []
    const row = compose.row
    const known = new Map(contacts.map((c) => [c.address, c]))
    const addresses = [...splitAddresses(row.sender), ...splitAddresses(row.originalBody || '')]
    return [...new Set(addresses)]
      .filter((a) => !ownAddresses.has(a))
      .map((a) => known.get(a) ?? {
        address: a,
        ...(a === row.sender.trim().toLowerCase() && row.senderName ? { name: row.senderName } : {}),
        lastAt: 0,
        lastSentAt: 0,
      })
      .slice(0, 6)
  }, [compose, contacts, ownAddresses])

  useEffect(() => {
    // Nach dem Senden geschlossen: Das nächste Fenster kommt wieder ganz.
    setDeparting(false)
    if (!compose) return
    setError(null)
    setSending(false)
    const draft = drafts.get(draftKey(compose))
    setFilledFor(draftKey(compose))
    setRestored(draft !== undefined)
    setToQuery('')
    if (draft !== undefined) {
      setRecipients(splitAddresses(draft.to))
      setSubject(draft.subject)
      setBody(draft.body)
    } else if (compose.mode === 'new') {
      // Vorbelegung, wenn ein Agent das Fenster über window.habmail öffnet.
      setRecipients(splitAddresses(compose.prefill?.to ?? ''))
      setSubject(compose.prefill?.subject ?? '')
      setBody(compose.prefill?.body ?? '')
    } else if (compose.mode === 'reply') {
      setRecipients(splitAddresses(compose.row.sender))
      setSubject(reSubject(compose.row.subject))
      setBody('')
    } else {
      setRecipients([])
      setSubject(fwdSubject(compose.row.subject))
      setBody('')
    }
    setAttachments([])
    appliedSignature.current = draft?.signature ?? ''
    // Vorbelegt mit dem Postfach, in dem die Mail ankam: aus dem heraus zu
    // antworten ist fast immer richtig. Änderbar bleibt es trotzdem — wer
    // mehrere Firmen führt, braucht das gelegentlich. Bei einer neuen Mail
    // gibt es keine Vorgabe; dann greift unten das erste Postfach.
    setFromId(compose.mode === 'new' ? '' : (compose.row.mailboxId ?? ''))

    let active = true
    void (async () => {
      try {
        const list = await listMailboxes(await user.getIdToken(), false, inboxOf(ownerId))
        if (!active) return
        setMailboxes(list)
        // Ohne Postfach an der Mail (Altbestand oder neue Mail) das erste
        // nehmen, statt den Versand scheitern zu lassen.
        setFromId((current) => (current !== '' ? current : (list[0]?.id ?? '')))
        if (list.length === 0) {
          setError(
            'Es ist kein Postfach hinterlegt. Ohne eines lässt sich nichts ' +
              'verschicken — unter „Postfächer verwalten" eines anlegen.',
          )
        }
      } catch (e) {
        if (!active) return
        /*
         * Hier wurde der Fehler verschluckt. Beim Antworten und Weiterleiten
         * fiel das nicht auf: dort steht das Postfach schon an der Mail, der
         * Versand lief also weiter. Bei einer neuen Mail gibt es keine
         * Vorgabe — dann blieb das Absender-Postfach leer und der Versand
         * scheiterte, ohne dass irgendwo stand, warum.
         */
        setError(
          tFormat("Die Postfächer ließen sich nicht laden: {0}. Ohne sie ist kein Absender wählbar.", e instanceof Error ? e.message : 'unbekannter Fehler'),
        )
      }
    })()
    return () => {
      active = false
    }
  }, [compose, ownerId, user])

  /**
   * Die Signatur des gewählten Postfachs im Text halten.
   *
   * Sie steht sichtbar im Feld statt unsichtbar beim Versand angehängt zu
   * werden — man soll sehen, was rausgeht, und sie noch ändern können. Beim
   * Wechsel des Absenders wird die alte ersetzt, nicht die neue angestapelt.
   */
  useEffect(() => {
    const next = signature.text.trim()
    const previous = appliedSignature.current
    if (next === previous) return

    setBody((current) => {
      const withoutOld =
        previous === '' ? current : current.replace(`\n\n${previous}`, '').replace(previous, '')
      return next === '' ? withoutOld : `${withoutOld.trimEnd()}\n\n${next}`
    })
    appliedSignature.current = next
  }, [signature.text, compose])

  const written = useRef<Draft & { key: string }>({ key: '', to: '', subject: '', body: '', signature: '' })
  useEffect(() => {
    written.current = { key: filledFor, to, subject, body, signature: appliedSignature.current }
  })

  // Gesichert wird beim Verlassen eines Entwurfs, egal wodurch: Schließen,
  // Esc oder „Antworten" an einer anderen Mail. Nur Senden und Verwerfen nicht.
  const finished = useRef(false)
  useEffect(() => {
    if (!compose) return
    finished.current = false
    return () => {
      const { key, ...draft } = written.current
      if (finished.current || key !== draftKey(compose)) return
      const ownText = draft.body.replace(draft.signature, '').trim()
      if (ownText !== '') drafts.set(draftKey(compose), draft)
      else drafts.delete(draftKey(compose))
    }
  }, [compose])

  const closeKeepingDraft = onClose

  useEffect(() => {
    if (!compose || inline) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeKeepingDraft()
    }
    globalThis.window.addEventListener('keydown', onKey)
    return () => globalThis.window.removeEventListener('keydown', onKey)
  }, [compose, inline, closeKeepingDraft])

  useEffect(() => {
    if (compose && inline) inlineBox.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [compose, inline])

  if (!compose) return null

  const active = compose
  const title =
    active.mode === 'reply'
      ? 'Antwort verfassen'
      : active.mode === 'forward'
        ? 'Weiterleiten'
        : 'Neue E-Mail'

  async function addFiles(files: FileList) {
    setError(null)
    const next = [...attachments]
    for (const file of Array.from(files)) {
      if (next.length >= MAX_ATTACHMENTS) {
        setError(tFormat("Höchstens {0} Anhänge.", MAX_ATTACHMENTS))
        break
      }
      const total = next.reduce((n, a) => n + a.bytes, 0)
      if (total + file.size > MAX_ATTACHMENT_TOTAL_BYTES) {
        setError(
          `„${file.name}" passt nicht mehr dazu — zusammen sind höchstens ` +
            `${MAX_ATTACHMENT_TOTAL_BYTES / 1024 / 1024} MB möglich.`,
        )
        break
      }
      next.push({
        filename: file.name,
        contentType: file.type || 'application/octet-stream',
        contentBase64: toBase64(new Uint8Array(await file.arrayBuffer())),
        bytes: file.size,
      })
    }
    setAttachments(next)
    // Zurücksetzen, damit dieselbe Datei erneut gewählt werden kann.
    if (fileInput.current !== null) fileInput.current.value = ''
  }

  function discardDraft() {
    finished.current = true
    drafts.delete(draftKey(active))
    onClose()
  }

  function submitOnModEnter(e: ReactKeyboardEvent<HTMLFormElement>) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      e.currentTarget.requestSubmit()
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (to === '') {
      setError(t('Bitte mindestens einen Empfänger angeben — Adresse tippen oder aus den Vorschlägen wählen.'))
      return
    }
    setSending(true)
    try {
      const token = await user.getIdToken(true)
      // Eine neue Mail zitiert nichts — dann bleibt der Zusammenhang leer.
      const context =
        active.mode === 'new'
          ? { originalFrom: '', originalSubject: '', originalBody: '' }
          : {
              originalFrom:
                active.row.senderName && active.row.sender
                  ? `${active.row.senderName} <${active.row.sender}>`
                  : active.row.sender || active.row.senderName || '—',
              originalSubject: active.row.subject || '(Ohne Betreff)',
              originalBody: active.row.originalBody || '',
            }

      const result = await requestSendMail(token, {
        kind: active.mode,
        to,
        subject: subject.trim(),
        body,
        mailboxId: fromId,
        attachments: attachments.map(({ filename, contentType, contentBase64 }) => ({
          filename,
          contentType,
          contentBase64,
        })),
        // Das Bild der Signatur reist getrennt vom Text: der Server baut
        // daraus eine HTML-Fassung mit <img src="cid:…">. Im Textfeld hat es
        // nichts zu suchen — dort steht nur, was man tippen kann.
        ...(signature.imageBase64 === ''
          ? {}
          : {
              signatureImage: {
                contentType: signature.imageType,
                contentBase64: signature.imageBase64,
                placement: signature.imagePlacement,
                align: signature.imageAlign,
                width: signature.imageWidth,
              },
            }),
        context,
      }, inboxOf(ownerId))
      // Gleich in „Gesendet" zeigen, nicht erst nach dem nächsten Abruf.
      await recordSentMail(ownerId, {
        messageId: result.messageId,
        mailboxId: result.mailbox ?? fromId,
        to,
        subject: subject.trim(),
        text: result.text ?? body,
        attachments,
      })
      finished.current = true
      drafts.delete(draftKey(active))
      onSent?.(to)
      setDeparting(true)
      // So lange, wie das Fenster zum Gehen braucht (App.css, compose-depart).
      window.setTimeout(onClose, 260)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Versand fehlgeschlagen')
    } finally {
      setSending(false)
    }
  }

  const fromBox = mailboxes.find((m) => m.id === fromId)

  const content = (
    <>
        <div className="modal-head compose-head">
          <h2 id="send-mail-title">{translateText(title)}</h2>
          <button
            type="button"
            className="ghost modal-close compose-close"
            onClick={closeKeepingDraft}
            aria-label={t("Schließen")}
            data-testid="send-mail-close"
          >
            ×
          </button>
        </div>
        {restored ? (
          <p className="muted small compose-restored">
            {t('Dein Entwurf von eben ist wieder da.')}{' '}
            <button type="button" className="link-btn" onClick={discardDraft}>
              {t('Verwerfen')}
            </button>
          </p>
        ) : null}
        <form
          className="send-mail-form"
          onSubmit={(e) => void handleSubmit(e)}
          onKeyDown={submitOnModEnter}
          name="habmail-compose"
          data-testid="send-mail-form"
        >
          {/* Kopfzeilen wie im Mailprogramm: Beschriftung links, Feld rechts,
              getrennt durch feine Linien statt einzelner Kästen. */}
          <div className="compose-fields">
            <div className="compose-field">
              <label className="compose-field-label" htmlFor="send-mail-to">{t("An")}</label>
              <RecipientField
                value={recipients}
                onChange={setRecipients}
                query={toQuery}
                onQueryChange={setToQuery}
                contacts={contacts}
                fromThisMail={fromThisMail}
                autoFocus={active.mode !== 'reply'}
              />
            </div>
            {/*
              Vorbelegt mit dem Postfach, in dem die Mail ankam. Bei nur einem
              Postfach steht der Absender nur da; erst ab zwei lohnt die Auswahl.
            */}
            <div className="compose-field">
              <label className="compose-field-label" htmlFor="send-mail-from">{t("Von")}</label>
              {mailboxes.length > 1 ? (
                <select
                  id="send-mail-from"
                  name="mailboxId"
                  className="compose-from"
                  value={fromId}
                  onChange={(e) => setFromId(e.target.value)}
                  aria-label={t("Absender-Postfach")}
                  data-testid="send-mail-from"
                >
                  {mailboxes.map((box) => (
                    <option key={box.id} value={box.id}>
                      {translateText(mailboxAddress(box))}
                    </option>
                  ))}
                </select>
              ) : (
                <span id="send-mail-from" className="compose-from compose-from--static">
                  {fromId === '' ? (
                    <span className="muted">{t("Kein Postfach hinterlegt — unter „Postfächer verwalten“ eines anlegen.")}</span>
                  ) : (
                    translateText(fromBox ? mailboxAddress(fromBox) : mailboxLabel(fromId))
                  )}
                </span>
              )}
            </div>
            <div className="compose-field">
              <label className="compose-field-label" htmlFor="send-mail-subject">{t("Betreff")}</label>
              <input
                id="send-mail-subject"
                name="subject"
                type="text"
                className="compose-subject"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                required
                maxLength={500}
                aria-label={t("Betreff")}
                data-testid="send-mail-subject"
              />
            </div>
          </div>
          <textarea
            id="send-mail-body"
            name="body"
            className="compose-body"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={12}
            autoFocus={active.mode === 'reply'}
            placeholder={t("Dein Text…")}
            aria-label={t("Nachricht")}
            data-testid="send-mail-body"
          />
          {active.mode === 'new' || inline ? null : (
            <details className="compose-original">
              <summary>
                {tFormat(
                  'Ursprüngliche Nachricht von {0} — wird darunter zitiert',
                  active.row.senderName || active.row.sender || '—',
                )}
              </summary>
              <div className="compose-original-text">
                {translateText(splitMailText(active.row.originalBody || '').main || '—')}
              </div>
            </details>
          )}
          {/* Das Bild steht nicht im Textfeld — dort ließe es sich nicht
              darstellen. Deshalb hier die Vorschau, so breit und so
              ausgerichtet, wie es in der Mail steht. */}
          {signature.imageBase64 !== '' ? (
            <div className="compose-signature-image">
              <div className="signature-preview-image" style={{ textAlign: signature.imageAlign }}>
                <img
                  src={signatureImageSrc(signature)}
                  alt={t("Bild der Signatur")}
                  style={{ width: `${signature.imageWidth}px`, maxWidth: '100%' }}
                />
              </div>
              <span className="muted small">
                {t("Signaturbild")}
                {' · '}
                {translateText(signature.imagePlacement === 'above'
                  ? t("über deinem Text")
                  : t("unter deinem Text"))}
                {' · '}
                {t("zu ändern unter „Signaturen“")}
              </span>
            </div>
          ) : null}

          {attachments.length > 0 ? (
            <ul className="compose-attachment-list">
              {attachments.map((a, i) => (
                <li key={`${a.filename}-${i}`}>
                  <span className="attachment-meta">
                    <strong>{translateText(a.filename)}</strong>
                    <span className="muted small">{translateText(formatBytes(a.bytes))}</span>
                  </span>
                  <button
                    type="button"
                    className="ghost small-btn"
                    aria-label={tFormat("{0} entfernen", a.filename)}
                    onClick={() => setAttachments((list) => list.filter((_, n) => n !== i))}
                  >{t("Entfernen")}</button>
                </li>
              ))}
            </ul>
          ) : null}
          <input
            ref={fileInput}
            id="send-mail-attachments"
            name="attachments"
            type="file"
            multiple
            className="compose-file-input"
            aria-label={t("Anhänge wählen")}
            data-testid="send-mail-attachments"
            onChange={(e) => {
              if (e.target.files) void addFiles(e.target.files)
            }}
          />

          {error ? (
            <p className="error" role="alert" data-testid="send-mail-error">
              {translateText(error)}
            </p>
          ) : null}
          <div className="modal-actions compose-actions">
            <button
              type="button"
              className="ghost compose-attach"
              onClick={() => fileInput.current?.click()}
              title={tFormat("Bis zu {0} Dateien, zusammen {1} MB", MAX_ATTACHMENTS, MAX_ATTACHMENT_TOTAL_BYTES / 1024 / 1024)}
            >
              <span aria-hidden>📎</span> {t("Anhang")}
            </button>
            <span className="muted small compose-shortcut">{t('Strg+Enter sendet')}</span>
            <button
              type="button"
              className="ghost"
              onClick={discardDraft}
              data-testid="send-mail-cancel"
            >{t("Verwerfen")}</button>
            {/* Ohne Absender-Postfach lehnt der Server ohnehin ab. Das hier
                zu sperren ist ehrlicher als ein Knopf, der ins Leere führt. */}
            <button
              type="submit"
              className="compose-send"
              disabled={sending || departing || fromId === ''}
              data-testid="send-mail-submit"
              data-state={departing ? 'sent' : sending ? 'sending' : undefined}
            >
              {sending ? <span className="compose-send-spinner" aria-hidden /> : null}
              {translateText(departing ? t("Gesendet") : sending ? t("Sende…") : fromId === '' ? t("Kein Absender") : t("Senden"))}
            </button>
          </div>
        </form>
    </>
  )

  if (inline) {
    return (
      <section
        ref={inlineBox}
        className="compose-inline"
        data-departing={departing ? '' : undefined}
        aria-labelledby="send-mail-title"
        data-testid="send-mail-dialog"
        data-compose-mode={active.mode}
        onKeyDown={(e) => {
          if (e.key === 'Escape') closeKeepingDraft()
        }}
      >
        {content}
      </section>
    )
  }

  return (
    <div
      className="modal-backdrop"
      data-departing={departing ? '' : undefined}
      role="presentation"
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) closeKeepingDraft()
      }}
    >
      <div
        className="modal-dialog card compose-dialog"
        role="dialog"
        aria-labelledby="send-mail-title"
        aria-modal="true"
        data-testid="send-mail-dialog"
        data-compose-mode={active.mode}
      >
        {content}
      </div>
    </div>
  )
}
