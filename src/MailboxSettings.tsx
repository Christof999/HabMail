import { getLocale, tFormat, t } from './i18n'
import { inboxOf } from './owner'

import { translateText } from './languageSession'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { User } from 'firebase/auth'
import {
  createMailbox,
  DEFAULT_PROVIDER,
  deleteMailbox,
  listMailboxes,
  mailboxLabel,
  MAIL_PROVIDER_PRESETS,
  suggestImapHost,
  updateMailbox,
  type Mailbox,
  type MailboxInput,
} from './mailboxesApi'
import { onValue, ref } from 'firebase/database'
import { getFirebaseDb } from './firebase'
import { userImportStatusPath, userPollStatusPath, userSentImportStatusPath } from './paths'
import { formatBytes } from './attachments'
import MicrosoftConnectButton from './MicrosoftConnectButton'
import {
  countOlderMails,
  importOlderMails,
  pollNow,
  stopOlderImport,
  type ImportFolder,
  type ImportStatus,
  type OlderCountReport,
  type PollReport,
  type PollStatus,
} from './usersApi'

/**
 * Altbestand nachholen.
 *
 * Der laufende Abruf holt nur, was neu dazukommt — beim allerersten Mal die
 * letzten 25 Mails. Alles, was vorher im Postfach lag, blieb bisher draußen;
 * bei einem Buchhaltungs-Posteingang ist das ausgerechnet der Teil mit den
 * Rechnungen des laufenden Jahres.
 *
 * Erst wird gezählt, dann entschieden: bei einem gewachsenen Postfach sind es
 * schnell über tausend Mails und ein paar hundert Megabyte, und die landen
 * anschließend in der Datenbank, die die App beim Öffnen komplett lädt.
 * Deshalb steht die Zahl vor dem Knopf und nicht dahinter.
 *
 * Der Auftrag selbst steht in der Datenbank, nicht in diesem Fenster. 1400
 * Mails brauchen ein bis zwei Stunden, überwiegend für die KI-Auswertung —
 * hinge der Fortschritt am offenen Tab, wäre jedes Schließen ein Abbruch. Der
 * Fünf-Minuten-Lauf treibt ihn weiter; wer das Fenster offen lässt, ist nur
 * schneller fertig, weil dann zusätzlich von hier aus gearbeitet wird.
 */
/*
 * Dasselbe gibt es für den Gesendet-Ordner, als eigener Abschnitt mit eigenem
 * Auftrag: gesendete Mails laufen ohne KI und deshalb um ein Vielfaches
 * schneller durch, und wer nur sie nachholen will, soll nicht den Posteingang
 * mitnehmen müssen.
 */
function OlderMailImport({ uid, folder = 'inbox' }: { uid: string; folder?: ImportFolder }) {
  const sent = folder === 'sent'
  const [since, setSince] = useState(() => `${new Date().getFullYear()}-01-01`)
  const [allAttachments, setAllAttachments] = useState(false)
  const [count, setCount] = useState<OlderCountReport | null>(null)
  const [counting, setCounting] = useState(false)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Kein State: der laufende Schleifendurchlauf muss den Abbruch sofort sehen,
  // nicht erst beim nächsten Rendern.
  const stop = useRef(false)

  // Der Fortschritt kommt aus der Datenbank, nicht aus dieser Schleife. Nur so
  // stimmt die Anzeige auch dann, wenn der Nachlauf zwischendurch vom
  // Fünf-Minuten-Takt weitergetrieben wurde.
  const [status, setStatus] = useState<ImportStatus | null>(null)
  useEffect(
    () =>
      onValue(
        ref(getFirebaseDb(), sent ? userSentImportStatusPath(uid) : userImportStatusPath(uid)),
        (snap) => {
          const value = snap.val()
          setStatus(value !== null && typeof value === 'object' ? (value as ImportStatus) : null)
        },
      ),
    [uid, sent],
  )

  async function look() {
    setError(null)
    setCounting(true)
    try {
      setCount(await countOlderMails({ since, folder, inbox: inboxOf(uid) }))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unbekannter Fehler')
    } finally {
      setCounting(false)
    }
  }

  async function start() {
    setError(null)
    setWorking(true)
    stop.current = false
    try {
      for (;;) {
        const report = await importOlderMails({ since, allAttachments, folder, inbox: inboxOf(uid) })
        const failed = report.mailboxes.find((box) => box.error !== undefined)
        if (failed !== undefined) {
          setError(tFormat("{0}: {1}", failed.mailbox, failed.error))
          break
        }
        if (!report.hasMore || stop.current) break
      }
      await look()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unbekannter Fehler')
    } finally {
      setWorking(false)
    }
  }

  async function halt() {
    stop.current = true
    try {
      await stopOlderImport({ folder, inbox: inboxOf(uid) })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unbekannter Fehler')
    }
  }

  const remaining = count?.remaining ?? 0
  const laufend = status?.running === true

  return (
    <section className="older-import">
      {sent ? (
        <>
          <h4>{t("Gesendete Mails laden")}</h4>
          <p className="muted small">{t("Holt den Gesendet-Ordner deiner Postfächer in den Ordner „Gesendet\" — auch, was du aus Outlook oder vom Handy verschickt hast. Neu Gesendetes kommt von allein; hier gehst du zurück. Ohne KI, deshalb deutlich schneller als beim Posteingang.")}</p>
        </>
      ) : (
        <>
          <h4>{t("Weitere Mails laden")}</h4>
          <p className="muted small">{t("Der letzte Monat kommt beim Anlegen von allein. Hier gehst du weiter zurück. Der laufende Abruf neuer Mails bleibt davon unberührt, und für den Altbestand gibt es keine Benachrichtigung.")}</p>
        </>
      )}

      <div className="older-import-row">
        <label>{t("ab")}<input
            type="date"
            value={since}
            onChange={(e) => setSince(e.target.value)}
            disabled={working || laufend}
          />
        </label>
        <button
          type="button"
          className="ghost"
          disabled={counting || working}
          onClick={() => void look()}
        >
          {translateText(counting ? t("Zähle …") : t("Nachsehen"))}
        </button>
      </div>

      {count !== null ? (
        <div className="older-import-count">
          {remaining === 0 ? (
            <p className="muted small">{t("Nichts nachzuholen — aus diesem Zeitraum ist alles da.")}</p>
          ) : (
            <>
              <p className="small">
                <strong>{translateText(remaining)}</strong>{t(" Mail")}{translateText(remaining === 1 ? '' : 's')}{t(" noch nicht in HabMail, zusammen ")}{translateText(formatBytes(count.remainingBytes))}.
              </p>
              <ul className="poll-report">
                {count.mailboxes.map((box) => (
                  <li key={box.mailbox}>
                    <strong>{translateText(mailboxLabel(box.mailbox))}</strong>{' '}
                    {box.error !== undefined ? (
                      <span className="mailbox-error">{translateText(box.error)}</span>
                    ) : (
                      <>
                        {translateText(box.remaining)}{t(" von ")}{translateText(box.total)} · {translateText(formatBytes(box.remainingBytes))}
                      </>
                    )}
                  </li>
                ))}
              </ul>
              <label className="older-import-option small">
                <input
                  type="checkbox"
                  checked={allAttachments}
                  onChange={(e) => setAllAttachments(e.target.checked)}
                  disabled={working || laufend}
                />
                {translateText(sent
                  ? t("Anhänge mit übernehmen")
                  : t("Alle Anhänge übernehmen, nicht nur die von Rechnungen und Mahnungen"))}
              </label>
              <p className="muted small">
                {translateText(sent
                  ? allAttachments
                    ? 'Achtung: eigene Angebote, Rechnungen und Fotos aus dem ganzen ' +
                      'Zeitraum landen dann in der Datenbank.'
                    : 'Anhänge werden mit Namen und Größe vermerkt; die Dateien bleiben ' +
                      'im Gesendet-Ordner des Postfachs.'
                  : allAttachments
                  ? 'Achtung: damit landen auch Werbe-PDFs und Newsletter-Bilder in der ' +
                    'Datenbank. HabMail lädt den Posteingang beim Öffnen am Stück — bei ' +
                    'einem ganzen Jahr macht sich das bemerkbar.'
                  : 'Bei allen anderen Mails wird der Anhang mit Namen und Größe vermerkt; ' +
                    'die Datei bleibt im Postfach und lässt sich dort öffnen.')}
              </p>
            </>
          )}
        </div>
      ) : null}

      {status !== null ? (
        <p className="small">
          {translateText(laufend ? t("Läuft") : status.stopped === true ? t("Angehalten") : t("Zuletzt"))}:{' '}
          {translateText(status.stored ?? 0)}{t(" übernommen, ")}{translateText(status.skipped ?? 0)}{t(" schon vorhanden")}{translateText((status.failed ?? 0) > 0 ? tFormat(", {0} fehlgeschlagen", status.failed) : '')}
          {translateText((status.remaining ?? 0) > 0 ? tFormat(" · noch {0} offen", status.remaining) : '')}
          {translateText(laufend && !working
            ? t(" · läuft im Hintergrund weiter, auch ohne offenes Fenster")
            : '')}
        </p>
      ) : null}
      {status?.error !== undefined ? (
        <p className="mailbox-error small">{translateText(status.error)}</p>
      ) : null}
      {error !== null ? <p className="mailbox-error small">{translateText(error)}</p> : null}

      <div className="older-import-row">
        {working || laufend ? (
          <button type="button" className="ghost" onClick={() => void halt()}>{t("Anhalten")}</button>
        ) : (
          <button type="button" disabled={remaining === 0} onClick={() => void start()}>
            {translateText(remaining === 0 ? t("Nachholen") : tFormat("{0} Mails nachholen", remaining))}
          </button>
        )}
        {laufend && !working ? (
          <button type="button" className="ghost" onClick={() => void start()}>{t("Hier weitermachen")}</button>
        ) : null}
      </div>
    </section>
  )
}

/**
 * Der Stand des automatischen Abholens.
 *
 * Ohne diese Zeile ist „die Mails kommen nur, wenn ich sie von Hand hole“
 * nicht von „der geplante Lauf startet gar nicht“ zu unterscheiden. Steht hier
 * nie ein geplanter Lauf, liegt es nicht am Abholen selbst, sondern daran,
 * dass der Cloud Scheduler die Funktion nicht auslöst.
 */
function AutomaticPollStatus({ uid }: { uid: string }) {
  const [status, setStatus] = useState<PollStatus | null>(null)
  // Die Uhr gehört in den Zustand, nicht in den Render: „vor 12 Minuten“ soll
  // von selbst weiterzählen, während das Fenster offen ist.
  const [now, setNow] = useState(() => Date.now())

  useEffect(
    () =>
      onValue(ref(getFirebaseDb(), userPollStatusPath(uid)), (snap) => {
        const value = snap.val()
        setStatus(value !== null && typeof value === 'object' ? (value as PollStatus) : null)
      }),
    [uid],
  )

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])

  if (status === null) {
    return (
      <p className="muted small">{t("Bisher ist kein Lauf verzeichnet. Nach dem nächsten Abholen steht hier, wann es zuletzt lief.")}</p>
    )
  }

  const when = new Date(status.at).toLocaleString(getLocale())
  const minutesAgo = Math.round((now - status.at) / 60_000)
  const automatic = status.trigger === 'geplant' || status.trigger === 'extern'
  // Der GitHub-Takt kommt oft verspätet; beim Cloud Scheduler sind fünf
  // Minuten verlässlich. Erst danach ist ein Hinweis mehr als Panikmache.
  const overdue = minutesAgo > (status.trigger === 'extern' ? 40 : 15)
  const label =
    status.trigger === 'geplant'
      ? 'automatisch'
      : status.trigger === 'extern'
        ? 'automatisch (GitHub)'
        : 'von Hand'

  return (
    <p className={!automatic || overdue ? 'mailbox-error' : 'muted small'}>{t("Zuletzt ")}{translateText(label)}{t(" abgeholt: ")}{translateText(when)}
      {translateText(status.ok
        ? `${status.stored ? tFormat(" · {0} neu", status.stored) : ''}` +
          `${status.sentStored ? tFormat(" · {0} gesendet", status.sentStored) : ''}`
        : tFormat(" · fehlgeschlagen{0}", status.error ? `: ${status.error}` : ''))}
      {translateText(status.sentError ? tFormat(" · Gesendet: {0}", status.sentError) : '')}
      {(!automatic || overdue) && status.ok ? (
        <>
          {' '}{t("— von selbst kommt gerade nichts. Das liegt nicht an den Einstellungen hier, sondern am Zeitplan: entweder fehlt der Cloud-Scheduler-Job in Google Cloud, oder er scheitert. Der Ersatzweg ist der Workflow „Mails abholen“ unter Actions, der keine Google-Rechte braucht.")}</>
      ) : null}
    </p>
  )
}

/**
 * Postfächer anlegen und ansehen.
 *
 * Die Zugangsdaten gehen an den Email-Proxy und werden dort verschlüsselt
 * gespeichert; HabMail selbst hält kein einziges Mailpasswort. Deshalb kommen
 * Benutzernamen hier auch nur maskiert zurück.
 */

type Props = {
  user: User
  ownerId: string
  onClose: () => void
}

type FormState = {
  provider: string
  id: string
  host: string
  port: string
  user: string
  password: string
  from: string
  imapHost: string
  imapPort: string
  imapPassword: string
  imapFolder: string
}

/**
 * Vorbelegt mit IONOS: die Postfächer, die hier zusammenlaufen, liegen alle
 * dort. Damit bleiben im Normalfall genau zwei Felder auszufüllen — Adresse
 * und Passwort. Die Server stehen unter „Servereinstellungen“ und nur dann
 * im Weg, wenn man sie wirklich braucht.
 */
const EMPTY_FORM: FormState = {
  provider: DEFAULT_PROVIDER.label,
  id: '',
  host: DEFAULT_PROVIDER.host,
  port: String(DEFAULT_PROVIDER.port),
  user: '',
  password: '',
  from: '',
  imapHost: DEFAULT_PROVIDER.imapHost,
  imapPort: String(DEFAULT_PROVIDER.imapPort),
  imapPassword: '',
  imapFolder: 'INBOX',
}

/**
 * Ein bestehendes Postfach ändern.
 *
 * Die Passwortfelder sind bewusst leer und nicht vorbelegt: Der Proxy gibt
 * gespeicherte Passwörter nie heraus — auch nicht maskiert an diese App. Was
 * leer bleibt, geht deshalb gar nicht erst mit und bleibt drüben unverändert.
 */
type EditState = {
  password: string
  /** Das neue Versand-Passwort auch fürs Abholen setzen. */
  imapSame: boolean
  imapPassword: string
  user: string
  from: string
  host: string
  port: string
  imapHost: string
  imapPort: string
  imapFolder: string
}

/**
 * Das Formular aus dem, was über das Postfach bekannt ist.
 *
 * `imapSuggestion` ist der Weg „Abholen einschalten": dort gibt es noch keinen
 * IMAP-Server, und der Vorschlag aus dem SMTP-Namen trifft bei den gängigen
 * Anbietern.
 */
function editStateFor(box: Mailbox, imapSuggestion: boolean): EditState {
  return {
    password: '',
    imapSame: true,
    imapPassword: '',
    user: '',
    from: box.from ?? '',
    host: box.host,
    port: String(box.port),
    imapHost: box.imap?.host ?? (imapSuggestion ? suggestImapHost(box.host) : ''),
    imapPort: String(box.imap?.port ?? DEFAULT_PROVIDER.imapPort),
    imapFolder: box.imap?.folder ?? 'INBOX',
  }
}

/** Aus „Müller GmbH" wird „mueller-gmbh" — der Proxy erlaubt nur diese Zeichen. */
function toId(value: string): string {
  return value
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
}

function toNumberOrUndefined(value: string): number | undefined {
  const parsed = Number.parseInt(value.trim(), 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

function monthAgo(): string {
  const date = new Date()
  date.setMonth(date.getMonth() - 1)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

export default function MailboxSettings({ user, ownerId, onClose }: Props) {
  const inbox = inboxOf(ownerId)
  const [mailboxes, setMailboxes] = useState<Mailbox[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [pollReport, setPollReport] = useState<PollReport | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [edit, setEdit] = useState<EditState | null>(null)
  const [editAdvanced, setEditAdvanced] = useState(false)

  const load = useCallback(
    async (verify: boolean) => {
      setError(null)
      if (verify) setBusy(true)
      else setLoading(true)
      try {
        const token = await user.getIdToken()
        setMailboxes(await listMailboxes(token, verify, inbox))
        if (verify) setNotice(t("Verbindungen geprüft."))
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Unbekannter Fehler')
      } finally {
        setLoading(false)
        setBusy(false)
      }
    },
    [user, inbox],
  )

  useEffect(() => {
    void load(false)
  }, [load])

  function applyPreset(label: string) {
    const preset = MAIL_PROVIDER_PRESETS.find((p) => p.label === label)
    if (preset === undefined) {
      // „Anderer Anbieter“: Felder leeren, damit klar ist, dass sie zu
      // füllen sind — und die Servereinstellungen gleich aufklappen.
      setForm((prev) => ({ ...prev, provider: label, host: '', imapHost: '' }))
      setShowAdvanced(true)
      setNotice(null)
      return
    }
    setForm((prev) => ({
      ...prev,
      provider: preset.label,
      host: preset.host,
      port: String(preset.port),
      imapHost: preset.imapHost,
      imapPort: String(preset.imapPort),
    }))
    setNotice(preset.hint ?? null)
  }

  /** Beim Tippen des SMTP-Servers den IMAP-Server vorschlagen, solange er leer ist. */
  function onHostChange(host: string) {
    setForm((prev) => ({
      ...prev,
      host,
      imapHost: prev.imapHost === '' ? suggestImapHost(host) : prev.imapHost,
    }))
  }

  async function submit() {
    setError(null)
    setNotice(null)
    setBusy(true)
    try {
      const input: MailboxInput = {
        id: form.id.trim() || toId(form.user),
        host: form.host.trim(),
        port: toNumberOrUndefined(form.port),
        user: form.user.trim(),
        password: form.password,
        ...(form.from.trim() === '' ? {} : { from: form.from.trim() }),
        ...(form.imapHost.trim() === ''
          ? {}
          : {
              imapHost: form.imapHost.trim(),
              imapPort: toNumberOrUndefined(form.imapPort),
              imapFolder: form.imapFolder.trim() || 'INBOX',
              // Leer lassen heißt: der Proxy nimmt das SMTP-Passwort.
              ...(form.imapPassword === '' ? {} : { imapPassword: form.imapPassword }),
            }),
      }

      const created = await createMailbox(await user.getIdToken(), input, inbox)
      setForm(EMPTY_FORM)
      setShowAdvanced(false)
      setShowForm(false)
      if (created.imap === undefined) {
        setNotice(
          tFormat("Postfach „{0}\" angelegt. Ohne IMAP-Server werden von hier keine Mails abgeholt.", created.id),
        )
      } else {
        const since = monthAgo()
        // Der Gesendet-Ordner des letzten Monats gleich mit — als Auftrag in
        // der Datenbank, den der Fünf-Minuten-Lauf zu Ende bringt. Scheitert
        // das (etwa ein älterer Proxy), bleibt der Posteingang davon unberührt.
        void importOlderMails({ since, folder: 'sent', inbox }).catch(() => {})
        try {
          await importOlderMails({ since, inbox })
          setNotice(
            tFormat("Postfach „{0}\" angelegt. Die Mails seit {1} werden geladen. Weitere Monate holst du unten nach.", created.id, since),
          )
        } catch (importError) {
          const detail =
            importError instanceof Error ? importError.message : 'Unbekannter Fehler'
          setNotice(
            tFormat("Postfach „{0}\" angelegt. Die Mails des letzten Monats ließen sich nicht starten: {1}", created.id, detail),
          )
        }
      }
      await load(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unbekannter Fehler')
    } finally {
      setBusy(false)
    }
  }

  async function remove(id: string) {
    setError(null)
    setBusy(true)
    try {
      await deleteMailbox(await user.getIdToken(), id, inbox)
      setConfirmDelete(null)
      setNotice(tFormat("Postfach „{0}\" entfernt.", id))
      await load(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unbekannter Fehler')
    } finally {
      setBusy(false)
    }
  }

  function startEdit(box: Mailbox, imapSuggestion = false) {
    setError(null)
    setNotice(null)
    setConfirmDelete(null)
    setEditing(box.id)
    setEdit(editStateFor(box, imapSuggestion))
    // Wer das Abholen einschalten will, will genau an die Serverfelder — und
    // wessen Versand scheitert, sieht dort, ob überhaupt der richtige Server
    // eingetragen ist.
    setEditAdvanced(imapSuggestion || box.reachable === false)
  }

  function cancelEdit() {
    setEditing(null)
    setEdit(null)
    setEditAdvanced(false)
  }

  function setEditField(patch: Partial<EditState>) {
    setEdit((prev) => (prev === null ? prev : { ...prev, ...patch }))
  }

  /**
   * Das geänderte Postfach speichern — und sofort nachsehen, ob es jetzt geht.
   *
   * Geschickt wird nur, was sich wirklich ändert. Ein leeres Passwortfeld ist
   * keine Änderung, sondern heißt „bleibt wie es ist": würde es als leerer
   * Wert mitgehen, wäre das gespeicherte Passwort weg. Die Kennung des
   * Postfachs rührt das nicht an, die schon geholten Mails hängen daran und
   * bleiben, wo sie sind.
   */
  async function saveEdit(box: Mailbox) {
    if (edit === null) return

    const patch: Partial<Omit<MailboxInput, 'id'>> = {}
    // Ein Postfach ohne IMAP-Server holt nichts ab; ein Passwort dafür wäre
    // eine Angabe ins Leere.
    const receives = box.imap !== undefined || edit.imapHost.trim() !== ''

    if (edit.password !== '') {
      patch.password = edit.password
      // Ohne eigenes IMAP-Passwort holt der Proxy mit dem Versand-Passwort ab.
      // Wird nur dieses geändert, bliebe das Abholen sonst auf dem alten
      // stehen — und aus „kann nicht senden" würde „kann nicht empfangen".
      if (edit.imapSame && receives) patch.imapPassword = edit.password
    }
    if (!edit.imapSame && edit.imapPassword !== '' && receives) {
      patch.imapPassword = edit.imapPassword
    }

    const login = edit.user.trim()
    if (login !== '') patch.user = login

    const from = edit.from.trim()
    if (from !== (box.from ?? '')) patch.from = from

    const host = edit.host.trim()
    if (host !== '' && host !== box.host) patch.host = host
    const port = toNumberOrUndefined(edit.port)
    if (port !== undefined && port !== box.port) patch.port = port

    const imapHost = edit.imapHost.trim()
    if (imapHost !== '' && imapHost !== (box.imap?.host ?? '')) patch.imapHost = imapHost
    if (imapHost !== '') {
      const imapPort = toNumberOrUndefined(edit.imapPort)
      if (imapPort !== undefined && imapPort !== box.imap?.port) patch.imapPort = imapPort
      const folder = edit.imapFolder.trim() || 'INBOX'
      if (folder !== (box.imap?.folder ?? 'INBOX')) patch.imapFolder = folder
    }

    if (Object.keys(patch).length === 0) {
      setError(
        'Nichts geändert. Die Passwortfelder sind absichtlich leer — tipp das neue ' +
          'Passwort hinein, das alte steht nirgends zum Überschreiben bereit.',
      )
      return
    }

    setError(null)
    setNotice(null)
    setBusy(true)
    try {
      const token = await user.getIdToken()
      await updateMailbox(token, box.id, patch, inbox)

      // Gleich mit Prüfung zurückholen: Wer gerade ein Passwort getippt hat,
      // will wissen, ob es das richtige war, und nicht erst einen zweiten Knopf
      // suchen müssen.
      const verified = await listMailboxes(token, true, inbox)
      setMailboxes(verified)
      cancelEdit()

      const fresh = verified.find((m) => m.id === box.id)
      const name = fresh?.from || mailboxLabel(box.id)
      if (fresh?.reachable === false) {
        setError(
          `Gespeichert, aber der Versand über „${name}" scheitert weiter: ` +
            `${fresh.message ?? 'unbekannter Fehler'}`,
        )
      } else if (fresh?.imapReachable === false) {
        setError(
          `Gespeichert, aber das Abholen für „${name}" scheitert weiter: ` +
            `${fresh.imapMessage ?? 'unbekannter Fehler'}`,
        )
      } else if (fresh?.reachable === true) {
        setNotice(
          `Gespeichert. Versand über „${name}" funktioniert` +
            `${fresh.imapReachable === true ? ', Abholen ebenfalls' : ''}.`,
        )
      } else {
        setNotice(tFormat("Gespeichert. Zur Erreichbarkeit von „{0}\" kam keine Antwort.", name))
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unbekannter Fehler')
    } finally {
      setBusy(false)
    }
  }

  /**
   * Sofort abholen. Beim Einrichten ist die Frage „warum kommt nichts an“
   * wichtiger als das Warten auf den nächsten Fünf-Minuten-Lauf — deshalb
   * kommt der Bericht ungeschönt zurück.
   */
  async function fetchNow() {
    setError(null)
    setNotice(null)
    setPollReport(null)
    setBusy(true)
    try {
      const report = await pollNow({ inbox })
      setPollReport(report)
      if (report.error !== undefined) {
        setError(tFormat("Der Email-Proxy meldet: {0}", report.error))
      } else if (report.mailboxes.length === 0) {
        setNotice(report.hint ?? 'Kein Postfach zum Abholen gefunden.')
      } else {
        const stored = report.mailboxes.reduce((n, m) => n + m.stored, 0)
        const fetched = report.mailboxes.reduce((n, m) => n + m.fetched, 0)
        setNotice(
          stored > 0
            ? `${stored} neue Mail${stored === 1 ? '' : 's'} übernommen.`
            : fetched > 0
              ? 'Alles schon vorhanden — nichts Neues dabei.'
              : 'Der Server hat keine neuen Mails geliefert.',
        )
      }
      await load(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unbekannter Fehler')
    } finally {
      setBusy(false)
    }
  }

  const formValid =
    form.host.trim() !== '' && form.user.trim() !== '' && form.password !== ''

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mailbox-settings-title"
      onClick={onClose}
    >
      <div className="modal card modal-wide" onClick={(e) => e.stopPropagation()}>
        <h3 id="mailbox-settings-title">{inbox === 'private' ? t("Mein privates Postfach") : t("Postfächer")}</h3>
        <p className="muted small">{inbox === 'private'
          ? t("Diesen Posteingang sehen nur Sie, nicht Ihre Kollegen. Hier ist Platz für ein Postfach, etwa Ihre persönliche Adresse. Es empfängt und versendet. Zugangsdaten liegen verschlüsselt im Email-Proxy.")
          : t("Zugangsdaten liegen verschlüsselt im Email-Proxy, nicht in HabMail. Ein Postfach mit IMAP-Server wird alle paar Minuten auf neue Mails geprüft. Beim Anlegen werden die Mails des letzten Monats geladen. Wie viele Postfächer möglich sind, hängt an der gebuchten Stufe: 2, 5 oder 15.")}</p>

        {error ? <p className="mailbox-error">{translateText(error)}</p> : null}
        {notice ? <p className="muted small">{translateText(notice)}</p> : null}

        <AutomaticPollStatus uid={ownerId} />

        <OlderMailImport uid={ownerId} />

        <OlderMailImport uid={ownerId} folder="sent" />

        {pollReport !== null && pollReport.mailboxes.length > 0 ? (
          <ul className="poll-report">
            {pollReport.mailboxes.map((m) => (
              <li key={m.mailbox}>
                <strong>{translateText(m.mailbox)}</strong>{' '}
                {m.error !== undefined ? (
                  <span className="mailbox-error">{translateText(m.error)}</span>
                ) : m.skipped !== undefined ? (
                  <span className="mailbox-error">{t("übersprungen: ")}{translateText(m.skipped)}</span>
                ) : (
                  <>
                    {translateText(m.fetched)}{t(" geholt · ")}{translateText(m.stored)}{t(" neu · ")}{translateText(m.duplicates)}{t(" schon da")}{translateText(m.failed > 0 ? tFormat(" · {0} fehlgeschlagen", m.failed) : '')}
                    {translateText(m.hasMore ? t(" · es liegt noch mehr bereit") : '')}
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : null}

        {loading ? (
          <p className="muted small">{t("Wird geladen …")}</p>
        ) : mailboxes.length === 0 ? (
          <p className="muted small">{t("Noch kein Postfach hinterlegt.")}</p>
        ) : (
          <ul className="mailbox-list">
            {mailboxes.map((box) => (
              <li key={box.id} className="mailbox-item">
                <div className="mailbox-item-head">
                  {/* Die Kennung des Proxys ist unlesbar; die Adresse ist das,
                      woran man das Postfach erkennt. Die Kennung bleibt als
                      Hinweistext, sie wird bei der Fehlersuche gebraucht. */}
                  <strong title={box.id}>{translateText(box.from || mailboxLabel(box.id))}</strong>
                  <span className="pill">{translateText(box.user)}</span>
                  {box.imap ? (
                    <span className="pill">{t("empfängt")}</span>
                  ) : (
                    <span className="pill pill-muted">{t("nur Versand")}</span>
                  )}
                  {box.source === 'env' ? (
                    <span className="pill pill-muted">{t("fest konfiguriert")}</span>
                  ) : null}
                </div>
                <div className="muted small">{t("Versand: ")}{translateText(box.host)}:{translateText(box.port)}
                  {translateText(box.imap ? tFormat(" · Empfang: {0}:{1}/{2}", box.imap.host, box.imap.port, box.imap.folder) : '')}
                </div>
                {box.reachable === false ? (
                  <div className="mailbox-error small">{t("Versand nicht erreichbar: ")}{translateText(box.message ?? 'unbekannter Fehler')}
                  </div>
                ) : null}
                {box.imapReachable === false ? (
                  <div className="mailbox-error small">{t("Empfang nicht erreichbar: ")}{translateText(box.imapMessage ?? 'unbekannter Fehler')}
                  </div>
                ) : null}

                {editing === box.id && edit !== null ? (
                  <div className="mailbox-edit">
                    <p className="muted small">{t("Die Passwortfelder sind leer, weil der Proxy gespeicherte Passwörter nicht herausgibt — auch nicht an HabMail. Leer heißt hier: bleibt, wie es ist.")}</p>

                    <label className="folder-modal-label">{t("Neues Passwort für den Versand")}<input
                        type="password"
                        value={edit.password}
                        autoComplete="new-password"
                        placeholder={t("unverändert")}
                        onChange={(e) => setEditField({ password: e.target.value })}
                      />
                    </label>

                    {box.imap !== undefined || edit.imapHost.trim() !== '' ? (
                      <label className="mailbox-edit-option small">
                        <input
                          type="checkbox"
                          checked={edit.imapSame}
                          onChange={(e) => setEditField({ imapSame: e.target.checked })}
                        />{t("Gilt auch fürs Abholen")}</label>
                    ) : null}
                    {edit.imapSame && box.imap !== undefined ? (
                      <p className="muted small">{t("Steht für das Abholen ein eigenes Passwort im Proxy, nimm den Haken heraus — sonst wird es mitüberschrieben.")}</p>
                    ) : null}

                    {edit.imapSame ? null : (
                      <label className="folder-modal-label">{t("Abweichendes Passwort fürs Abholen (IMAP)")}<input
                          type="password"
                          value={edit.imapPassword}
                          autoComplete="new-password"
                          placeholder={t("unverändert")}
                          onChange={(e) => setEditField({ imapPassword: e.target.value })}
                        />
                      </label>
                    )}

                    <button
                      type="button"
                      className="ghost small-btn mailbox-advanced-toggle"
                      aria-expanded={editAdvanced}
                      onClick={() => setEditAdvanced((v) => !v)}
                    >
                      {translateText(editAdvanced
                        ? t("Servereinstellungen ausblenden")
                        : t("Servereinstellungen ändern"))}
                    </button>

                    {editAdvanced ? (
                      <div className="mailbox-advanced">
                        <label className="folder-modal-label">{t("Benutzername für die Anmeldung")}<input
                            type="text"
                            value={edit.user}
                            autoComplete="off"
                            placeholder={box.user}
                            onChange={(e) => setEditField({ user: e.target.value })}
                          />
                        </label>
                        <label className="folder-modal-label">{t("Absenderadresse")}<input
                            type="text"
                            value={edit.from}
                            placeholder={t("buero@meine-firma.de")}
                            onChange={(e) => setEditField({ from: e.target.value })}
                          />
                        </label>
                        <div className="mailbox-form-row">
                          <label className="folder-modal-label">{t("SMTP-Server (Versand)")}<input
                              type="text"
                              value={edit.host}
                              onChange={(e) => setEditField({ host: e.target.value })}
                            />
                          </label>
                          <label className="folder-modal-label mailbox-port">{t("Port")}<input
                              type="text"
                              inputMode="numeric"
                              value={edit.port}
                              onChange={(e) => setEditField({ port: e.target.value })}
                            />
                          </label>
                        </div>
                        <div className="mailbox-form-row">
                          <label className="folder-modal-label">{t("IMAP-Server (Empfang)")}<input
                              type="text"
                              value={edit.imapHost}
                              placeholder={t("imap.ionos.de")}
                              onChange={(e) => setEditField({ imapHost: e.target.value })}
                            />
                          </label>
                          <label className="folder-modal-label mailbox-port">{t("Port")}<input
                              type="text"
                              inputMode="numeric"
                              value={edit.imapPort}
                              onChange={(e) => setEditField({ imapPort: e.target.value })}
                            />
                          </label>
                        </div>
                        <label className="folder-modal-label">{t("IMAP-Ordner")}<input
                            type="text"
                            value={edit.imapFolder}
                            onChange={(e) => setEditField({ imapFolder: e.target.value })}
                          />
                        </label>
                        {box.imap === undefined ? (
                          <p className="muted small">{t("Ohne IMAP-Server kann über dieses Postfach nur verschickt werden.")}</p>
                        ) : null}
                      </div>
                    ) : null}

                    <div className="mailbox-item-actions">
                      <button type="button" className="ghost" disabled={busy} onClick={cancelEdit}>{t("Abbrechen")}</button>
                      <button type="button" disabled={busy} onClick={() => void saveEdit(box)}>
                        {translateText(busy ? t("Speichere und prüfe …") : t("Speichern und prüfen"))}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="mailbox-item-actions">
                    {box.source === 'registry' && confirmDelete !== box.id ? (
                      <>
                        {box.imap === undefined ? (
                          <button
                            type="button"
                            className="ghost"
                            disabled={busy}
                            onClick={() => startEdit(box, true)}
                          >{t("Abholen einschalten")}</button>
                        ) : null}
                        <button
                          type="button"
                          className="ghost"
                          disabled={busy}
                          onClick={() => startEdit(box)}
                        >{t("Bearbeiten")}</button>
                      </>
                    ) : null}
                    {box.source === 'registry' ? (
                      confirmDelete === box.id ? (
                        <>
                          <button
                            type="button"
                            className="ghost"
                            onClick={() => setConfirmDelete(null)}
                          >{t("Abbrechen")}</button>
                          <button
                            type="button"
                            className="btn-danger"
                            disabled={busy}
                            onClick={() => void remove(box.id)}
                          >{t("Wirklich entfernen")}</button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="ghost"
                          disabled={busy}
                          onClick={() => setConfirmDelete(box.id)}
                        >{t("Entfernen")}</button>
                      )
                    ) : null}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        <MicrosoftConnectButton user={user} inbox={inbox} onConnected={() => void load(true)} />
        {showForm ? (
          <div className="mailbox-form">
            <label className="folder-modal-label">{t("Anbieter")}<select
                value={form.provider}
                onChange={(e) => applyPreset(e.target.value)}
              >
                {MAIL_PROVIDER_PRESETS.map((preset) => (
                  <option key={preset.label} value={preset.label}>
                    {translateText(preset.label)}
                  </option>
                ))}
                <option value="__custom__">{t("Anderer Anbieter …")}</option>
              </select>
            </label>
            <label className="folder-modal-label">{t("E-Mail-Adresse")}<input
                type="email"
                value={form.user}
                autoComplete="off"
                placeholder={t("buero@meine-firma.de")}
                onChange={(e) => setForm((p) => ({ ...p, user: e.target.value }))}
              />
            </label>
            <label className="folder-modal-label">{t("Passwort")}<input
                type="password"
                value={form.password}
                autoComplete="new-password"
                onChange={(e) => setForm((p) => ({ ...p, password: e.target.value }))}
              />
            </label>
            <p className="muted small">{t("Versand über ")}<code>{translateText(form.host || '—')}</code>{t(", Empfang über")}{' '}
              <code>{translateText(form.imapHost || '—')}</code>.
            </p>

            <button
              type="button"
              className="ghost small-btn mailbox-advanced-toggle"
              aria-expanded={showAdvanced}
              onClick={() => setShowAdvanced((v) => !v)}
            >
              {translateText(showAdvanced ? t("Servereinstellungen ausblenden") : t("Servereinstellungen ändern"))}
            </button>

            {showAdvanced ? (
              <div className="mailbox-advanced">
                <label className="folder-modal-label">{t("Kurzname")}<input
                    type="text"
                    value={form.id}
                    placeholder={toId(form.user) || 'firma'}
                    onChange={(e) => setForm((p) => ({ ...p, id: e.target.value }))}
                  />
                </label>
                <div className="mailbox-form-row">
                  <label className="folder-modal-label">{t("SMTP-Server (Versand)")}<input
                      type="text"
                      value={form.host}
                      placeholder={t("smtp.ionos.de")}
                      onChange={(e) => onHostChange(e.target.value)}
                    />
                  </label>
                  <label className="folder-modal-label mailbox-port">{t("Port")}<input
                      type="text"
                      inputMode="numeric"
                      value={form.port}
                      onChange={(e) => setForm((p) => ({ ...p, port: e.target.value }))}
                    />
                  </label>
                </div>
                <div className="mailbox-form-row">
                  <label className="folder-modal-label">{t("IMAP-Server (Empfang)")}<input
                      type="text"
                      value={form.imapHost}
                      placeholder={t("imap.ionos.de")}
                      onChange={(e) => setForm((p) => ({ ...p, imapHost: e.target.value }))}
                    />
                  </label>
                  <label className="folder-modal-label mailbox-port">{t("Port")}<input
                      type="text"
                      inputMode="numeric"
                      value={form.imapPort}
                      onChange={(e) => setForm((p) => ({ ...p, imapPort: e.target.value }))}
                    />
                  </label>
                </div>
                <label className="folder-modal-label">{t("IMAP-Passwort (nur wenn es ein anderes ist)")}<input
                    type="password"
                    value={form.imapPassword}
                    autoComplete="new-password"
                    onChange={(e) => setForm((p) => ({ ...p, imapPassword: e.target.value }))}
                  />
                </label>
                <p className="muted small">{t("Ohne IMAP-Server kann über dieses Postfach nur verschickt werden.")}</p>
              </div>
            ) : null}

            <div className="modal-actions">
              <button
                type="button"
                className="ghost"
                onClick={() => {
                  setShowForm(false)
                  setForm(EMPTY_FORM)
                }}
              >{t("Abbrechen")}</button>
              <button type="button" disabled={busy || !formValid} onClick={() => void submit()}>
                {translateText(busy ? t("Wird angelegt …") : t("Postfach anlegen"))}
              </button>
            </div>
          </div>
        ) : (
          <div className="modal-actions">
            <button type="button" className="ghost" onClick={onClose}>{t("Schließen")}</button>
            <button
              type="button"
              className="ghost"
              disabled={busy || loading}
              onClick={() => void load(true)}
            >
              {translateText(busy ? t("Prüfe …") : t("Verbindungen prüfen"))}
            </button>
            <button
              type="button"
              className="ghost"
              disabled={busy || loading}
              onClick={() => void fetchNow()}
            >
              {translateText(busy ? t("Hole …") : t("Jetzt abholen"))}
            </button>
            <button type="button" onClick={() => setShowForm(true)}>{t("Postfach hinzufügen")}</button>
          </div>
        )}
      </div>
    </div>
  )
}
