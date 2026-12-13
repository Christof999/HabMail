import { tFormat, t } from './i18n'

import { translateText } from './languageSession'

import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from 'react'
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
} from 'firebase/auth'
import { get, onValue, push, ref, update } from 'firebase/database'
import { getFirebaseAuth, getFirebaseDb } from './firebase'
import { parseEmailsTree } from './normalizeEmail'
import {
  buildGeminiItems,
  requestGeminiSearch,
} from './geminiSearch'
import type { EmailRow, SuggestedFolder } from './types'
import {
  addSavedFilter,
  loadSavedFilters,
  removeSavedFilter,
  type SavedFilter,
} from './savedFilters'
import { SendMailModal, type ComposeState } from './SendMailModal'
import {
  createAgentApi,
  installAgentApi,
  type AgentComposeInput,
} from './agentApi'
import {
  buildFolderTree,
  collectDescendantFolderIds,
  flattenFolderOptions,
  parseMailFoldersTree,
  rtdbEmailFieldPath,
  rtdbEmailRecordPath,
  type MailFolder,
} from './mailFolders'
import {
  allThreadKeys,
  buildThreadsForKeys,
  orderThreadsByGeminiRank,
  subjectThreadKey,
  threadKeysMatchingQuery,
  type EmailThread,
} from './threading'
import {
  clearCachedInbox,
  loadCachedInbox,
  rememberedOwner,
  rememberOwner,
  saveCachedInbox,
} from './inboxCache'
import { SentView } from './SentView'
import { mailboxLabel } from './mailboxesApi'
import { MoveToFolderSheet } from './MoveToFolderSheet'
import {
  Toast,
  ToastAction,
  ToastClose,
  ToastRegion,
  ToastTitle,
  createToaster,
} from '@ui-sdk/react/toast'
import { FolderNav } from './FolderNav'
import { folderRowMailDragLeave, MAIL_DROP_INBOX } from './folderDrop'
import AccountMenu from './AccountMenu'
import MailboxSettings from './MailboxSettings'
import SignatureSettings from './SignatureSettings'
import NotificationSettings from './NotificationSettings'
import { showForegroundNotifications } from './push'
import AccountingView from './AccountingView'
import CalendarView, { type CalendarDraft } from './CalendarView'
import { MailReader, MailRow } from './MailReader'
import { forgetMailLink, linkedMailId, takeWerkbankHandoff } from './werkbankHandoff'
import { INBOX_TABS, INBOX_TAB_LABELS, inboxTabOf, type InboxTab } from './inboxTabs'
import {
  ARCHIVE_FOLDER_NAME,
  dayKey,
  findArchiveFolder,
  greetingName,
  isCarriedOver,
  planDayStart,
  startOfDay,
  threadWrittenAt,
} from './dayStart'
import { DayHero } from './DayHero'
import { MorningScreen } from './MorningScreen'
import { watchEvents, type CalendarEvent } from './calendar'
import UserSettings from './UserSettings'
import { whoAmI } from './usersApi'
import { userAttachmentDataPath, userEmailsPath, userFoldersPath, userMailHtmlPath } from './paths'
import { canManageMailboxes, dataOwnerId, postGate, privateOwnerId, type Inbox } from './owner'
import {
  CATEGORY_LABELS,
  EMAIL_CATEGORIES,
  type EmailCategory,
} from './categories'
import './App.css'

function AppLogoMark({ className }: { className?: string }) {
  return (
    <img
      src="/favicon.svg"
      alt=""
      width={48}
      height={48}
      decoding="async"
      className={['app-logo', className].filter(Boolean).join(' ')}
    />
  )
}

function norm(s: string) {
  return s.toLowerCase()
}

function sortKey(r: EmailRow): number {
  if (typeof r.ingestedAt === 'number') return r.ingestedAt
  const t = Date.parse(r.receivedAt)
  return Number.isFinite(t) ? t : 0
}

/** Bleibt gleich, solange dieselben Nachrichten in der Unterhaltung stehen. */
function threadKey(thread: EmailThread): string {
  return thread.membersDesc
    .map((r) => r.id)
    .sort()
    .join('|')
}

/** dataTransfer-Typ + JSON-Payload für Thread-Verschieben per Drag and Drop */
const HABMAIL_THREAD_DRAG_MIME = 'application/x-habmail-thread'

/**
 * Safari/WebKit (inkl. iPad mit Maus) setzt bei `dragover` oft ein leeres
 * `dataTransfer.types` und meldet `effectAllowed` inkonsistent. Ohne
 * `preventDefault` auf dem Ziel ist kein Drop möglich — daher Session-Flag.
 */
let habmailThreadDragSessionActive = false


type HabmailThreadDragPayload = { habmailThread: true; memberIds: string[] }

function stringifyThreadDragPayload(memberIds: string[]): string {
  const p: HabmailThreadDragPayload = { habmailThread: true, memberIds }
  return JSON.stringify(p)
}

function parseThreadDragPayload(raw: string): string[] | null {
  try {
    const o = JSON.parse(raw) as HabmailThreadDragPayload
    if (!o || o.habmailThread !== true || !Array.isArray(o.memberIds)) {
      return null
    }
    return o.memberIds.filter((id) => typeof id === 'string' && id.length > 0)
  } catch {
    return null
  }
}

function dragEventHasHabmailThread(e: DragEvent): boolean {
  if (habmailThreadDragSessionActive) return true
  const types = Array.from(e.dataTransfer.types ?? [])
  if (types.includes(HABMAIL_THREAD_DRAG_MIME)) return true
  const ea = e.dataTransfer.effectAllowed
  if (
    types.includes('text/plain') &&
    (ea === 'move' || ea === 'copyMove' || ea === 'all')
  ) {
    return true
  }
  return false
}

function threadFromDragMemberIds(
  allRows: EmailRow[],
  memberIds: string[],
): EmailThread | null {
  if (!memberIds.length) return null
  const idSet = new Set(memberIds)
  const first = allRows.find((r) => idSet.has(r.id))
  if (!first) return null
  const key = subjectThreadKey(first.subject, first.id)
  const threads = buildThreadsForKeys(allRows, new Set([key]))
  return threads[0] ?? null
}

export default function App() {
  const [configError, setConfigError] = useState<string | null>(null)
  const [user, setUser] = useState<import('firebase/auth').User | null>(null)
  /** `null`, solange die Claims noch nicht gelesen sind. */
  const [teamOwnerId, setTeamOwnerId] = useState<string | null>(null)
  /** Der private Posteingang der Person — nur im Büro eines Betriebs mit Post. */
  const [privateOwner, setPrivateOwner] = useState<string | null>(null)
  const [inbox, setInbox] = useState<Inbox>('team')
  const ownerId = inbox === 'private' && privateOwner !== null ? privateOwner : teamOwnerId
  const [postBlocked, setPostBlocked] = useState<string | null>(null)
  const [mayManageMailboxes, setMayManageMailboxes] = useState(true)
  const [authReady, setAuthReady] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [loginError, setLoginError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [rows, setRows] = useState<EmailRow[]>([])
  /** Der Posteingang ist da — aus dem Gerätespeicher oder schon live. */
  const [inboxReady, setInboxReady] = useState(false)
  /** „Jetzt" für die Zeitangaben der Liste — neu bei jedem Datenstand. */
  const [listNow, setListNow] = useState(() => Date.now())
  const [query, setQuery] = useState('')
  const [searchMode, setSearchMode] = useState<'keywords' | 'gemini'>(
    'keywords',
  )
  const [geminiOrderedIds, setGeminiOrderedIds] = useState<string[] | null>(
    null,
  )
  const [geminiLoading, setGeminiLoading] = useState(false)
  const [geminiError, setGeminiError] = useState<string | null>(null)
  const [rtdbListenError, setRtdbListenError] = useState<string | null>(null)
  const [savedFilters, setSavedFilters] = useState<SavedFilter[]>([])
  const [showSaveFilterForm, setShowSaveFilterForm] = useState(false)
  const [saveFilterName, setSaveFilterName] = useState('')
  const [filterFeedback, setFilterFeedback] = useState<string | null>(null)
  const [compose, setCompose] = useState<ComposeState | null>(null)
  const [folders, setFolders] = useState<MailFolder[]>([])
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null)
  /** Der Ordner „Gesendet" — eigene Ansicht, eigene Daten. */
  const [showSent, setShowSent] = useState(false)
  const [showFolderModal, setShowFolderModal] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [newFolderParentId, setNewFolderParentId] = useState<string | null>(
    null,
  )
  const [folderActionError, setFolderActionError] = useState<string | null>(
    null,
  )
  const [moveBusyKey, setMoveBusyKey] = useState<string | null>(null)
  /** Die Unterhaltung, für die gerade das Verschieben-Fenster offen ist. */
  const [moveTarget, setMoveTarget] = useState<EmailThread | null>(null)
  const [renameFolderTarget, setRenameFolderTarget] = useState<{
    id: string
    name: string
  } | null>(null)
  const [renameFolderInput, setRenameFolderInput] = useState('')
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<{
    id: string
    name: string
  } | null>(null)
  const [folderOpsBusy, setFolderOpsBusy] = useState(false)
  const [threadDeleteTarget, setThreadDeleteTarget] =
    useState<EmailThread | null>(null)
  const [deleteThreadBusy, setDeleteThreadBusy] = useState(false)
  const [mailDropHighlightId, setMailDropHighlightId] = useState<
    string | null
  >(null)
  /**
   * Mails, die hereinkamen, während die App offen war. Sie gleiten in die
   * Liste, statt plötzlich dazustehen — wer gerade liest, sieht so, dass sich
   * oben etwas getan hat. Der erste Stand beim Öffnen zählt nicht dazu.
   */
  const [arrivedIds, setArrivedIds] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => {
    if (arrivedIds.size === 0) return
    const timer = setTimeout(() => setArrivedIds(new Set()), 2500)
    return () => clearTimeout(timer)
  }, [arrivedIds])
  const [toaster] = useState(() => createToaster())
  useEffect(() => () => toaster.dismiss(), [toaster])
  const announceFiled = useCallback(
    (count: number, undo: () => void) => {
      toaster(
        tFormat(count === 1 ? 'Neuer Tag: {0} Unterhaltung abgelegt' : 'Neuer Tag: {0} Unterhaltungen abgelegt', count),
        { duration: 8000, action: { label: t('Rückgängig'), onAction: undo } },
      )
    },
    [toaster],
  )
  /**
   * Die Begrüßung am Morgen. `filed` kommt nach, sobald das Aufräumen fertig
   * ist; dessen Meldung mit „Rückgängig" wartet, bis die Begrüßung weg ist —
   * hinter ihr liefe sie ungesehen ab.
   */
  const [morning, setMorning] = useState<{ open: boolean; filed: number | null; undo: (() => void) | null }>({
    open: false,
    filed: null,
    undo: null,
  })
  const morningOpen = useRef(false)
  const dismissMorning = useCallback(() => {
    if (!morningOpen.current) return
    morningOpen.current = false
    try {
      localStorage.setItem(`habmail:greeted:${ownerId}`, dayKey(Date.now()))
    } catch {
      /* Ohne Speicher kommt die Begrüßung beim nächsten Öffnen eben wieder. */
    }
    setMorning((m) => ({ ...m, open: false }))
    if (morning.filed !== null && morning.filed > 0 && morning.undo !== null) announceFiled(morning.filed, morning.undo)
  }, [morning, announceFiled, ownerId])

  // Einmal am Tag, beim ersten Öffnen oder Zurückkehren. Als gesehen gilt
  // sie erst, wenn man sie weggeklickt hat. Ein ferngesteuerter Browser (ein
  // Agent) soll gleich arbeiten können, statt erst einen Bildschirm wegzuklicken.
  useEffect(() => {
    if (!ownerId || postBlocked || configError || navigator.webdriver) return
    const greetedKey = `habmail:greeted:${ownerId}`
    const check = () => {
      if (document.visibilityState !== 'visible' || morningOpen.current) return
      try {
        if (localStorage.getItem(greetedKey) === dayKey(Date.now())) return
      } catch {
        return
      }
      morningOpen.current = true
      // Wer die App über Nacht offen ließ, sähe sonst Datum und Zahlen von gestern.
      setListNow(Date.now())
      setMorning({ open: true, filed: null, undo: null })
    }
    check()
    document.addEventListener('visibilitychange', check)
    return () => document.removeEventListener('visibilitychange', check)
  }, [ownerId, postBlocked, configError])
  const announceSent = useCallback(
    (to: string) => {
      const first = to.split(',')[0]?.trim() ?? ''
      const more = to.split(',').length - 1
      toaster.success(
        more > 0 ? tFormat('Gesendet an {0} und {1} weitere', first, more) : tFormat('Gesendet an {0}', first),
        { duration: 4000 },
      )
    },
    [toaster],
  )
  // Jeder Benutzer hat seinen eigenen Zweig; ohne Anmeldung gibt es keinen.
  const emailsPath = ownerId ? userEmailsPath(ownerId) : ''
  const attachmentsPath = ownerId ? userAttachmentDataPath(ownerId, 'emails') : ''
  const foldersPath = ownerId ? userFoldersPath(ownerId) : ''
  const mailHtmlPath = ownerId ? userMailHtmlPath(ownerId) : ''

  const [categoryFilter, setCategoryFilter] = useState<EmailCategory | null>(null)
  const [inboxTab, setInboxTab] = useState<InboxTab>('wichtig')
  /**
   * Die offene Unterhaltung. Der Index bleibt dabei, damit nach „Erledigt"
   * die nächste an derselben Stelle aufgeht statt wieder die oberste.
   */
  const [selection, setSelection] = useState<{ key: string; index: number } | null>(null)
  const [mailboxFilter, setMailboxFilter] = useState<string | null>(null)
  const [showMailboxSettings, setShowMailboxSettings] = useState(() => new URLSearchParams(window.location.search).get('settings') === 'mailboxes')
  const [showUserSettings, setShowUserSettings] = useState(false)
  const [showSignatures, setShowSignatures] = useState(false)
  const [showNotifications, setShowNotifications] = useState(false)
  /** Posteingang oder Buchhaltung — zwei Sichten auf dieselben Daten. */
  const [view, setView] = useState<'inbox' | 'accounting' | 'calendar'>('inbox')
  // Ein Terminvorschlag von außen (Agent oder Einladung aus einer Mail): der
  // Kalender öffnet damit sein Formular. eventId ist gesetzt, wenn ein
  // bestehender Termin angepasst wird.
  const [calendarDraft, setCalendarDraft] = useState<CalendarDraft | null>(null)
  const [calendarEditId, setCalendarEditId] = useState<string | null>(null)
  const [calendarEvents, setCalendarEvents] = useState<CalendarEvent[]>([])
  const clearCalendarDraft = useCallback(() => {
    setCalendarDraft(null)
    setCalendarEditId(null)
  }, [])
  const showCalendar = useCallback((draft: CalendarDraft, eventId: string | null = null) => {
    setCalendarEditId(eventId)
    setCalendarDraft(draft)
    setView('calendar')
  }, [])
  const [isAdmin, setIsAdmin] = useState(false)
  const [isCompactLayout, setIsCompactLayout] = useState(() => {
    if (typeof globalThis.window === 'undefined') return false
    return globalThis.window.matchMedia('(max-width: 767px)').matches
  })
  const [folderDrawerOpen, setFolderDrawerOpen] = useState(false)

  /** Zwischen Betrieb und privatem Posteingang wechseln: Auswahl und Liste gehören zum alten. */
  function chooseInbox(next: Inbox) {
    if (next === inbox) return
    setInbox(next)
    setRows([])
    setSelection(null)
    setSelectedFolderId(null)
    setMailboxFilter(null)
    setShowSent(false)
    setCompose(null)
    setQuery('')
  }

  useEffect(() => {
    try {
      const auth = getFirebaseAuth()
      let active = true
      let unsubscribe = () => {}
      // Erst die Anmeldung aus Werkbank Büro übernehmen, sonst blitzt die Anmeldemaske auf.
      void takeWerkbankHandoff(auth)
        .catch(() => setLoginError(t("Die Anmeldung aus Werkbank Büro ist abgelaufen. Bitte hier anmelden.")))
        .finally(() => {
          if (!active) return
          unsubscribe = onAuthStateChanged(auth, (u) => {
            setUser(u)
            if (!u) {
              setTeamOwnerId(null)
              setPrivateOwner(null)
              setInbox('team')
              setPostBlocked(null)
              setMayManageMailboxes(true)
            }
            setAuthReady(true)
          })
        })
      return () => {
        active = false
        unsubscribe()
      }
    } catch (e) {
      setConfigError(e instanceof Error ? e.message : String(e))
      setAuthReady(true)
      return () => {}
    }
  }, [])

  useEffect(() => {
    if (!user) return
    let active = true
    // Bis das frische Token da ist, gilt der Besitzer vom letzten Mal — damit
    // der gemerkte Posteingang sofort gezeigt werden kann.
    const remembered = rememberedOwner(user.uid)
    if (remembered !== null) setTeamOwnerId(remembered)
    user
      .getIdTokenResult(true)
      .then((result) => {
        if (!active) return
        const claims = result.claims as Record<string, unknown>
        rememberOwner(user.uid, dataOwnerId(user.uid, claims))
        setTeamOwnerId(dataOwnerId(user.uid, claims))
        setPrivateOwner(privateOwnerId(user.uid, claims))
        setPostBlocked(postGate(claims))
        setMayManageMailboxes(canManageMailboxes(claims))
      })
      .catch(() => {
        if (!active) return
        setTeamOwnerId(user.uid)
        setPrivateOwner(null)
        setPostBlocked(null)
        setMayManageMailboxes(true)
      })
    return () => {
      active = false
    }
  }, [user])

  useEffect(() => {
    if (!user) {
      setIsAdmin(false)
      return
    }
    let active = true
    whoAmI({})
      .then(({ isAdmin: admin }) => {
        if (active) setIsAdmin(admin)
      })
      .catch(() => {
        // Kein Adminrecht oder Functions noch nicht ausgerollt — dann bleibt
        // die Verwaltung schlicht verborgen.
        if (active) setIsAdmin(false)
      })
    return () => {
      active = false
    }
  }, [user])

  useEffect(() => {
    if (!ownerId || postBlocked || configError) return
    setRtdbListenError(null)
    const db = getFirebaseDb()

    // Zuerst der gemerkte Stand von diesem Gerät, damit nicht eine leere Liste
    // dasteht, bis die Datenbank geantwortet hat. Kommt sie zuerst, gilt sie.
    let live = false
    let liveIds: Set<string> | null = null
    let saveTimer: ReturnType<typeof setTimeout> | undefined
    setInboxReady(false)
    void loadCachedInbox(ownerId).then((cached) => {
      if (!live && cached !== null && cached.length > 0) {
        setRows(cached)
        setInboxReady(true)
      }
    })

    const stop = onValue(
      ref(db, emailsPath),
      (snap) => {
        live = true
        setRtdbListenError(null)
        setListNow(Date.now())
        const list = parseEmailsTree(snap.val(), attachmentsPath)
        list.sort((a, b) => sortKey(b) - sortKey(a))
        const known = liveIds
        liveIds = new Set(list.map((r) => r.id))
        if (known !== null) {
          const arrived = list.filter((r) => !known.has(r.id)).map((r) => r.id)
          if (arrived.length > 0) setArrivedIds(new Set(arrived))
        }
        setRows(list)
        setInboxReady(true)
        // Nicht bei jeder einzelnen Änderung schreiben — ein Stapel neuer
        // Mails meldet sich Mail für Mail.
        clearTimeout(saveTimer)
        saveTimer = setTimeout(() => void saveCachedInbox(ownerId, list), 1500)
      },
      (err) => {
        live = true
        setRtdbListenError(err.message)
        setRows([])
      },
    )
    return () => {
      live = true
      clearTimeout(saveTimer)
      stop()
    }
  }, [ownerId, postBlocked, configError, emailsPath, attachmentsPath])

  useEffect(() => {
    if (!ownerId || postBlocked || configError) return
    const db = getFirebaseDb()
    return onValue(
      ref(db, foldersPath),
      (snap) => {
        setFolders(parseMailFoldersTree(snap.val()))
      },
      () => {
        /* optional: setFolders([]) */
      },
    )
  }, [ownerId, postBlocked, configError, foldersPath])

  // Neuer Tag, leerer Posteingang: beim ersten Öffnen des Tages — und wenn
  // die App über Mitternacht offen war, beim Zurückkehren — wird abgelegt,
  // was von früher noch herumsteht. Gemerkt je Gerät; ein zweites Gerät
  // findet danach einfach nichts mehr zu tun.
  useEffect(() => {
    if (!ownerId || postBlocked || configError) return
    const markerKey = `habmail:dayStart:${ownerId}`
    let running = false

    async function tidyUp() {
      const today = dayKey(Date.now())
      let done: string | null = null
      try {
        done = localStorage.getItem(markerKey)
      } catch {
        // Ohne Speicher wird eben bei jedem Öffnen nachgesehen — das Ergebnis ist dasselbe.
      }
      if (running || done === today) return
      running = true
      try {
        const db = getFirebaseDb()
        const [mailSnap, folderSnap] = await Promise.all([
          get(ref(db, emailsPath)),
          get(ref(db, foldersPath)),
        ])
        // Erst merken, wenn der Posteingang da ist: Ohne Verbindung soll der
        // Tag nicht als erledigt gelten. Ab hier zählt er, auch wenn das
        // Verschieben scheitert (etwa ohne Schreibrecht) — sonst würde es bei
        // jedem Zurückkehren in den Tab erneut versucht.
        try {
          localStorage.setItem(markerKey, today)
        } catch {
          /* siehe oben */
        }
        const all = parseEmailsTree(mailSnap.val(), attachmentsPath)
        const existing = parseMailFoldersTree(folderSnap.val())
        const moves = planDayStart(buildThreadsForKeys(all, allThreadKeys(all)), existing, Date.now())
        if (moves.length > 0) {
          let archiveId = findArchiveFolder(existing)?.id
          if (archiveId === undefined && moves.some((m) => m.folderId === null)) {
            const created = await push(ref(db, foldersPath), {
              name: ARCHIVE_FOLDER_NAME,
              parentId: null,
              createdAt: Date.now(),
              createdBy: 'tagesstart',
            })
            archiveId = created.key ?? undefined
          }
          const byId = new Map(all.map((r) => [r.id, r]))
          const before: Record<string, unknown> = {}
          const after: Record<string, unknown> = {}
          for (const move of moves) {
            for (const id of move.rowIds) {
              const path = rtdbEmailFieldPath(emailsPath, id, 'folderId')
              before[path] = byId.get(id)?.folderId ?? null
              after[path] = move.folderId ?? archiveId ?? null
            }
          }
          await update(ref(db), after)
          const undo = () => void update(ref(db), before)
          if (morningOpen.current) setMorning((m) => ({ ...m, filed: moves.length, undo }))
          else announceFiled(moves.length, undo)
        }
      } catch (e) {
        // Kein Grund für eine Meldung: Wer nicht verschieben darf (in einem
        // Betrieb etwa alle außer Inhaber und Büro), sieht den Posteingang
        // einfach wie bisher. Morgen wird es wieder versucht.
        console.warn('Tagesstart: Posteingang nicht aufgeräumt', e)
      } finally {
        running = false
      }
    }

    void tidyUp()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void tidyUp()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [ownerId, postBlocked, configError, emailsPath, foldersPath, attachmentsPath, announceFiled])

  useEffect(() => {
    if (!user) {
      setSavedFilters([])
      return
    }
    setSavedFilters(loadSavedFilters(user.uid))
  }, [user])

  useEffect(() => {
    const mq = globalThis.window.matchMedia('(max-width: 767px)')
    const sync = () => setIsCompactLayout(mq.matches)
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])

  useEffect(() => {
    if (!isCompactLayout) setFolderDrawerOpen(false)
  }, [isCompactLayout])

  /*
   * Solange das Fenster im Vordergrund steht, zeigt der Browser von sich aus
   * nichts an — der Service Worker bekommt die Meldung gar nicht erst. Ohne
   * diese Zeile bliebe ausgerechnet die Probe aus den Einstellungen
   * ergebnislos, wenn man dabei zusieht.
   */
  useEffect(() => {
    if (user === null) return
    return showForegroundNotifications()
  }, [user])

  // Für den Abgleich an der Mail. Der Kalender selbst liest dieselben Termine
  // noch einmal, sobald die Ansicht offen ist.
  useEffect(() => {
    if (user === null) {
      setCalendarEvents([])
      return
    }
    return watchEvents(user.uid, setCalendarEvents, () => {})
  }, [user])

  useEffect(() => {
    if (!isCompactLayout || !folderDrawerOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFolderDrawerOpen(false)
    }
    globalThis.window.addEventListener('keydown', onKey)
    return () => globalThis.window.removeEventListener('keydown', onKey)
  }, [isCompactLayout, folderDrawerOpen])

  useEffect(() => {
    if (!isCompactLayout || !folderDrawerOpen) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [isCompactLayout, folderDrawerOpen])

  const openNewCompose = useCallback((prefill?: AgentComposeInput) => {
    setCompose({ mode: 'new', prefill: prefill ?? {} })
    setFolderDrawerOpen(false)
  }, [])

  /*
   * KI-Agenten finden die Felder eines Dialogs im Accessibility-Tree ihres
   * Werkzeugs oft nicht — sie sehen den Knopf, aber nicht das Formular
   * dahinter. Deshalb liegt eine kleine API auf window.habmail; siehe
   * AGENTS.md. Sie verschickt als der angemeldete Nutzer, kann also nichts,
   * was er nicht auch über den Senden-Knopf könnte.
   */
  const agentStateRef = useRef({ user, rows })
  agentStateRef.current = { user, rows }

  useEffect(() => {
    const api = createAgentApi({
      getUser: () => agentStateRef.current.user,
      getRows: () => agentStateRef.current.rows,
      openCompose: (input) => openNewCompose(input),
      openCalendar: (draft) => showCalendar(draft),
    })
    return installAgentApi(api)
  }, [openNewCompose, showCalendar])

  /**
   * Tastenkürzel außerhalb von Eingabefeldern: n neue Mail, j/k nächste und
   * vorige Unterhaltung, e erledigt, r antworten, Esc zurück zur Liste.
   * Der Handler liest die Aktionen über eine Ref, damit er nicht bei jeder
   * neuen Mail ab- und wieder angemeldet wird.
   */
  const keyActionsRef = useRef<Partial<Record<string, () => void>>>({})

  useEffect(() => {
    if (user === null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const el = document.activeElement
      const tag = el?.tagName.toLowerCase()
      if (
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        (el instanceof HTMLElement && el.isContentEditable) ||
        document.querySelector('[aria-modal="true"]') !== null
      ) {
        return
      }
      if (e.key === 'n') {
        e.preventDefault()
        setCompose((current) => current ?? { mode: 'new', prefill: {} })
        return
      }
      const action = keyActionsRef.current[e.key]
      if (action === undefined) return
      e.preventDefault()
      action()
    }
    globalThis.window.addEventListener('keydown', onKey)
    return () => globalThis.window.removeEventListener('keydown', onKey)
  }, [user])

  /**
   * Suche und Filter gehen über alle Ordner. Der Posteingang zeigt nur den
   * heutigen Tag — die Zahlen an den Filterknöpfen zählen aber alles, und
   * wer auf „Rechnung 276" tippt, soll auch 276 Rechnungen sehen.
   */
  const spansAllFolders =
    query.trim().length > 0 ||
    (searchMode === 'gemini' && geminiOrderedIds !== null) ||
    categoryFilter !== null ||
    mailboxFilter !== null

  /**
   * Kategorie und Postfach schränken schon vor dem Bilden der Unterhaltungen
   * ein — sonst zöge eine passende Mail den ganzen Verlauf mit herein.
   */
  const visibleRows = useMemo(() => {
    if (categoryFilter === null && mailboxFilter === null) return rows
    return rows.filter(
      (r) =>
        (categoryFilter === null || r.categoryId === categoryFilter) &&
        (mailboxFilter === null || (r.mailboxId ?? '') === mailboxFilter),
    )
  }, [rows, categoryFilter, mailboxFilter])

  /** Postfächer, aus denen tatsächlich Mails da sind. */
  const knownMailboxIds = useMemo(() => {
    const ids = new Set<string>()
    for (const r of rows) {
      if (r.mailboxId) ids.add(r.mailboxId)
    }
    return [...ids].sort((a, b) => a.localeCompare(b, 'de'))
  }, [rows])

  /** Wie viele Mails je Postfach — für die Zahlen an den Filterknöpfen. */
  const mailboxCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const r of rows) {
      if (r.mailboxId) counts.set(r.mailboxId, (counts.get(r.mailboxId) ?? 0) + 1)
    }
    return counts
  }, [rows])

  /** Wie viele Mails je Kategorie — für die Zahlen an den Filterknöpfen. */
  const categoryCounts = useMemo(() => {
    const counts = new Map<EmailCategory, number>()
    for (const r of rows) {
      if (mailboxFilter !== null && (r.mailboxId ?? '') !== mailboxFilter) continue
      counts.set(r.categoryId, (counts.get(r.categoryId) ?? 0) + 1)
    }
    return counts
  }, [rows, mailboxFilter])

  /** Unterhaltungen (nach Betreff / Re:/Fwd:/AW: zusammengefasst) */
  const displayThreads = useMemo(() => {
    if (searchMode === 'gemini') {
      if (geminiOrderedIds === null) {
        return buildThreadsForKeys(visibleRows, allThreadKeys(visibleRows))
      }
      if (geminiOrderedIds.length === 0) return []
      const map = new Map(visibleRows.map((r) => [r.id, r]))
      const keys = new Set<string>()
      for (const id of geminiOrderedIds) {
        const r = map.get(id)
        if (r) keys.add(subjectThreadKey(r.subject, r.id))
      }
      const threads = buildThreadsForKeys(visibleRows, keys)
      return orderThreadsByGeminiRank(threads, geminiOrderedIds)
    }
    const q = norm(query.trim())
    const keys = threadKeysMatchingQuery(visibleRows, q, norm)
    return buildThreadsForKeys(visibleRows, keys)
  }, [searchMode, visibleRows, query, geminiOrderedIds])

  const threadListTotalMessages = useMemo(
    () => displayThreads.reduce((n, t) => n + t.membersAsc.length, 0),
    [displayThreads],
  )

  function threadHeadFolderId(thread: EmailThread): string | null {
    const fid = thread.membersDesc[0].folderId?.trim()
    return fid ? fid : null
  }

  const folderThreads = useMemo(() => {
    if (spansAllFolders) return displayThreads
    return displayThreads.filter((thread) => {
      const fid = threadHeadFolderId(thread)
      if (selectedFolderId === null) return !fid
      return fid === selectedFolderId
    })
  }, [displayThreads, selectedFolderId, spansAllFolders])

  // Die Reiter teilen nur den Posteingang selbst. Eine Suche geht über alles,
  // und in einem Ordner liegt ohnehin schon Zusammengehöriges.
  const showInboxTabs = !spansAllFolders && selectedFolderId === null

  const inboxTabCounts = useMemo(() => {
    const counts: Record<InboxTab, number> = { wichtig: 0, rechnungen: 0, rest: 0 }
    for (const th of folderThreads) counts[inboxTabOf(th.membersDesc[0].categoryId)]++
    return counts
  }, [folderThreads])

  // Im Posteingang steht oben, was heute kam; darunter, was von früher noch
  // offen ist. Die Tastatur läuft in derselben Reihenfolge.
  const todayStart = startOfDay(listNow)
  const browsedThreads = useMemo(() => {
    if (!showInboxTabs) return folderThreads
    const inTab = folderThreads.filter((th) => inboxTabOf(th.membersDesc[0].categoryId) === inboxTab)
    return [
      ...inTab.filter((th) => threadWrittenAt(th) >= todayStart),
      ...inTab.filter((th) => threadWrittenAt(th) < todayStart),
    ]
  }, [folderThreads, showInboxTabs, inboxTab, todayStart])

  const filedCount = useMemo(() => rows.filter((r) => r.folderId?.trim()).length, [rows])

  const firstOlderIndex = showInboxTabs
    ? browsedThreads.findIndex((th) => threadWrittenAt(th) < todayStart)
    : -1
  const olderAllOpen =
    firstOlderIndex !== -1 &&
    browsedThreads.slice(firstOlderIndex).every((th) => isCarriedOver(th, listNow))

  const dayStats = useMemo(() => {
    const inbox = displayThreads.filter((th) => !threadHeadFolderId(th))
    return {
      fresh: inbox.filter((th) => threadWrittenAt(th) >= todayStart).length,
      open: inbox.filter((th) => isCarriedOver(th, listNow)).length,
    }
  }, [displayThreads, todayStart, listNow])

  const selectedIndex = (() => {
    if (browsedThreads.length === 0) return -1
    if (selection !== null) {
      const found = browsedThreads.findIndex((th) => threadKey(th) === selection.key)
      if (found !== -1) return found
      // Die offene ist verschwunden (abgelegt, verschoben): die nächste an
      // derselben Stelle. Auf dem Handy auch — wie beim Wischen durch einen Stapel.
      return Math.min(selection.index, browsedThreads.length - 1)
    }
    // Am Schirm ist die Leseansicht immer da, also steht dort die oberste.
    // Auf dem Handy bleibt die Liste stehen, bis jemand antippt.
    return isCompactLayout ? -1 : 0
  })()
  const selectedThread = selectedIndex === -1 ? null : browsedThreads[selectedIndex]

  function openThread(index: number) {
    const thread = browsedThreads[index]
    if (thread === undefined) return
    setSelection({ key: threadKey(thread), index })
    if (thread.membersDesc[0].userRead !== true) void markThreadRead(thread)
    document
      .querySelector(`[data-thread-key="${CSS.escape(threadKey(thread))}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }

  // Aus Werkbank Büro: die dort gewählte Mail aufschlagen, sobald sie in der Liste steht.
  const [mailLink, setMailLink] = useState(linkedMailId)
  useEffect(() => {
    if (mailLink === null) return
    const index = browsedThreads.findIndex((th) => th.membersDesc.some((member) => member.id === mailLink))
    if (index === -1) return
    setMailLink(null)
    forgetMailLink()
    setSelection({ key: threadKey(browsedThreads[index]), index })
  }, [mailLink, browsedThreads])

  function pickInboxTab(tab: InboxTab) {
    setInboxTab(tab)
    setSelection(null)
  }

  keyActionsRef.current =
    view === 'inbox' && !showSent && compose === null
      ? {
          j: () => openThread(Math.min(selectedIndex + 1, browsedThreads.length - 1)),
          k: () => openThread(Math.max(selectedIndex - 1, 0)),
          e: () => selectedThread && void fileThread(selectedThread),
          r: () => selectedThread && setCompose({ mode: 'reply', row: selectedThread.membersDesc[0] }),
          Escape: () => isCompactLayout && setSelection(null),
        }
      : {}

  // Antworten und Weiterleiten stehen unter ihrer Mail, wenn die gerade offen
  // ist; sonst (z.B. aus „Gesendet") als Fenster.
  const inlineComposeRowId =
    compose !== null &&
    compose.mode !== 'new' &&
    view === 'inbox' &&
    !showSent &&
    selectedThread?.membersAsc.some((r) => r.id === compose.row.id)
      ? compose.row.id
      : null

  const folderTree = useMemo(() => buildFolderTree(folders), [folders])

  /**
   * Ungelesene je Ordner.
   *
   * Gezählt werden Nachrichten, nicht Unterhaltungen — dieselbe Zahl, die
   * jedes Mailprogramm zeigt. Und nur die im Ordner selbst: Stünde in einem
   * Elternordner die Summe seiner Kinder, stünde dieselbe Mail zweimal in der
   * Leiste, einmal oben und einmal unten.
   */
  const unreadByFolder = useMemo(() => {
    const counts = new Map<string, number>()
    for (const row of rows) {
      if (row.userRead === true) continue
      const key = row.folderId?.trim() || MAIL_DROP_INBOX
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return counts
  }, [rows])
  async function markThreadRead(thread: EmailThread) {
    if (!user) return
    setFolderActionError(null)
    const db = getFirebaseDb()
    const updates: Record<string, unknown> = {}
    for (const r of thread.membersAsc) {
      updates[rtdbEmailFieldPath(emailsPath, r.id, 'userRead')] = true
    }
    try {
      await update(ref(db), updates)
    } catch (e) {
      setFolderActionError(
        e instanceof Error ? e.message : 'Gelesen konnte nicht gespeichert werden',
      )
    }
  }

  async function markThreadUnread(thread: EmailThread) {
    if (!user) return
    setFolderActionError(null)
    const db = getFirebaseDb()
    const updates: Record<string, unknown> = {}
    for (const r of thread.membersAsc) {
      updates[rtdbEmailFieldPath(emailsPath, r.id, 'userRead')] = false
    }
    try {
      await update(ref(db), updates)
    } catch (e) {
      setFolderActionError(
        e instanceof Error
          ? e.message
          : 'Ungelesen konnte nicht gespeichert werden',
      )
    }
  }

  function handleMailDragOverFolder(e: DragEvent, folderId: string) {
    if (!dragEventHasHabmailThread(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setMailDropHighlightId(folderId)
  }

  function handleMailDragEnterFolder(e: DragEvent, folderId: string) {
    if (!dragEventHasHabmailThread(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setMailDropHighlightId(folderId)
  }

  function handleMailDragOverInbox(e: DragEvent) {
    if (!dragEventHasHabmailThread(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setMailDropHighlightId(MAIL_DROP_INBOX)
  }

  function handleMailDragEnterInbox(e: DragEvent) {
    if (!dragEventHasHabmailThread(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setMailDropHighlightId(MAIL_DROP_INBOX)
  }

  function handleMailDragLeaveInbox(e: DragEvent) {
    folderRowMailDragLeave(e, MAIL_DROP_INBOX, setMailDropHighlightId)
  }

  function handleMailDragLeaveFolder(e: DragEvent, folderId: string) {
    folderRowMailDragLeave(e, folderId, setMailDropHighlightId)
  }

  function readThreadDragPayload(e: DragEvent): string[] | null {
    const fromPlain = parseThreadDragPayload(
      e.dataTransfer.getData('text/plain'),
    )
    if (fromPlain?.length) return fromPlain
    return parseThreadDragPayload(
      e.dataTransfer.getData(HABMAIL_THREAD_DRAG_MIME),
    )
  }

  function handleMailDropOnFolder(e: DragEvent, folderId: string) {
    e.preventDefault()
    habmailThreadDragSessionActive = false
    setMailDropHighlightId(null)
    const memberIds = readThreadDragPayload(e)
    if (!memberIds?.length) return
    const thread = threadFromDragMemberIds(rows, memberIds)
    if (!thread) return
    void moveThreadToFolder(thread, folderId)
  }

  function handleMailDropOnInbox(e: DragEvent) {
    e.preventDefault()
    habmailThreadDragSessionActive = false
    setMailDropHighlightId(null)
    const memberIds = readThreadDragPayload(e)
    if (!memberIds?.length) return
    const thread = threadFromDragMemberIds(rows, memberIds)
    if (!thread) return
    void moveThreadToFolder(thread, null)
  }

  async function moveThreadToFolder(
    thread: EmailThread,
    targetFolderId: string | null,
  ): Promise<boolean> {
    if (!user) return false
    setFolderActionError(null)
    setMoveBusyKey(threadKey(thread))
    const db = getFirebaseDb()
    const updates: Record<string, unknown> = {}
    for (const r of thread.membersAsc) {
      const path = rtdbEmailFieldPath(emailsPath, r.id, 'folderId')
      updates[path] = targetFolderId
    }
    try {
      await update(ref(db), updates)
      return true
    } catch (e) {
      setFolderActionError(
        e instanceof Error ? e.message : 'Verschieben fehlgeschlagen',
      )
      return false
    } finally {
      setMoveBusyKey(null)
    }
  }

  /** Den vorgeschlagenen Ordner finden — oder anlegen, falls er gelöscht wurde. */
  async function ensureFolder(target: SuggestedFolder): Promise<string> {
    if (folders.some((f) => f.id === target.id)) return target.id
    const key = norm(target.name.trim())
    const byName = folders.find((f) => norm(f.name.trim()) === key)
    if (byName !== undefined) return byName.id
    const created = await push(ref(getFirebaseDb(), foldersPath), {
      name: target.name,
      parentId: null,
      createdAt: Date.now(),
      createdBy: 'ki',
    })
    return created.key ?? ''
  }

  /** „Erledigt": gelesen und in den Ordner, den die KI vorgeschlagen hat. */
  async function fileThread(thread: EmailThread) {
    if (!user) return
    const target = thread.membersDesc.find((r) => r.suggestedFolder)?.suggestedFolder
    if (target === undefined) {
      setFolderActionError(null)
      setMoveTarget(thread)
      return
    }
    setFolderActionError(null)
    const db = getFirebaseDb()
    const before: Record<string, unknown> = {}
    const after: Record<string, unknown> = {}
    try {
      const folderId = await ensureFolder(target)
      for (const r of thread.membersAsc) {
        const folderPath = rtdbEmailFieldPath(emailsPath, r.id, 'folderId')
        const readPath = rtdbEmailFieldPath(emailsPath, r.id, 'userRead')
        before[folderPath] = r.folderId ?? null
        before[readPath] = r.userRead === true
        after[folderPath] = folderId
        after[readPath] = true
      }
      await update(ref(db), after)
    } catch (e) {
      setFolderActionError(e instanceof Error ? e.message : 'Ablegen fehlgeschlagen')
      return
    }
    toaster(tFormat('Abgelegt in „{0}"', target.name), {
      duration: 6000,
      action: {
        label: t('Rückgängig'),
        onAction: () => update(ref(db), before),
      },
    })
  }

  async function createMailFolder() {
    if (!user) return
    const name = newFolderName.trim()
    if (!name) return
    setFolderActionError(null)
    try {
      const db = getFirebaseDb()
      await push(ref(db, foldersPath), {
        name,
        parentId: newFolderParentId,
        createdAt: Date.now(),
      })
      setNewFolderName('')
      setNewFolderParentId(null)
      setShowFolderModal(false)
    } catch (e) {
      setFolderActionError(
        e instanceof Error ? e.message : 'Ordner konnte nicht angelegt werden',
      )
    }
  }

  async function renameMailFolder(folderId: string, newName: string) {
    if (!user) return
    const name = newName.trim()
    if (!name) return
    setFolderActionError(null)
    setFolderOpsBusy(true)
    try {
      const db = getFirebaseDb()
      await update(ref(db), {
        [`${foldersPath}/${folderId}/name`]: name,
      })
      setRenameFolderTarget(null)
    } catch (e) {
      setFolderActionError(
        e instanceof Error ? e.message : 'Umbenennen fehlgeschlagen',
      )
    } finally {
      setFolderOpsBusy(false)
    }
  }

  async function deleteThreadFromDb(thread: EmailThread) {
    if (!user) return
    setFolderActionError(null)
    setDeleteThreadBusy(true)
    const db = getFirebaseDb()
    const updates: Record<string, unknown> = {}
    for (const r of thread.membersAsc) {
      updates[rtdbEmailRecordPath(emailsPath, r.id)] = null
      // Die Dateien liegen neben der Mail — ohne das blieben sie für immer.
      if (r.attachments?.some((a) => a.dataPath !== undefined)) {
        updates[`${attachmentsPath}/${r.id}`] = null
      }
      if (r.hasHtml) updates[`${mailHtmlPath}/${r.id}`] = null
    }
    try {
      await update(ref(db), updates)
      setThreadDeleteTarget(null)
    } catch (e) {
      setFolderActionError(
        e instanceof Error ? e.message : 'Löschen fehlgeschlagen',
      )
    } finally {
      setDeleteThreadBusy(false)
    }
  }

  async function deleteMailFolder(folderId: string) {
    if (!user) return
    setFolderActionError(null)
    setFolderOpsBusy(true)
    const db = getFirebaseDb()
    const toRemove = collectDescendantFolderIds(folders, folderId)
    const idSet = new Set(toRemove)
    const updates: Record<string, unknown> = {}
    for (const id of toRemove) {
      updates[`${foldersPath}/${id}`] = null
    }
    for (const r of rows) {
      const fid = r.folderId?.trim()
      if (fid && idSet.has(fid)) {
        updates[rtdbEmailFieldPath(emailsPath, r.id, 'folderId')] = null
      }
    }
    try {
      await update(ref(db), updates)
      if (selectedFolderId && idSet.has(selectedFolderId)) {
        setSelectedFolderId(null)
      }
      setDeleteFolderTarget(null)
    } catch (e) {
      setFolderActionError(
        e instanceof Error ? e.message : 'Ordner konnte nicht gelöscht werden',
      )
    } finally {
      setFolderOpsBusy(false)
    }
  }

  async function runGeminiSearch(searchQuery?: string) {
    if (!user) return
    const q = (searchQuery ?? query).trim()
    if (!q) return
    setGeminiLoading(true)
    setGeminiError(null)
    try {
      const token = await user.getIdToken(true)
      const items = buildGeminiItems(rows)
      if (items.length === 0) {
        setGeminiOrderedIds([])
        return
      }
      const ids = await requestGeminiSearch(token, q, items)
      setGeminiOrderedIds(ids)
    } catch (e) {
      setGeminiError(
        e instanceof Error ? e.message : 'KI-Suche fehlgeschlagen',
      )
      setGeminiOrderedIds(null)
    } finally {
      setGeminiLoading(false)
    }
  }

  function saveCurrentFilter() {
    if (!user || !query.trim()) return
    const name =
      saveFilterName.trim() || query.trim().slice(0, 56) || 'Filter'
    const next = addSavedFilter(user.uid, savedFilters, {
      name,
      query: query.trim(),
      mode: searchMode,
    })
    setSavedFilters(next)
    setSaveFilterName('')
    setShowSaveFilterForm(false)
    setFilterFeedback('Gespeichert.')
    window.setTimeout(() => setFilterFeedback(null), 2200)
  }

  function deleteSavedFilter(id: string) {
    if (!user) return
    setSavedFilters(removeSavedFilter(user.uid, savedFilters, id))
  }

  async function applySavedFilter(f: SavedFilter) {
    setGeminiError(null)
    setQuery(f.query)
    if (f.mode === 'keywords') {
      setSearchMode('keywords')
      setGeminiOrderedIds(null)
      return
    }
    setSearchMode('gemini')
    setGeminiOrderedIds(null)
    await runGeminiSearch(f.query)
  }

  /** Suche und Filter leeren — zurück auf die grüne Wiese. */
  function backToToday() {
    setQuery('')
    setGeminiOrderedIds(null)
    setGeminiError(null)
    setCategoryFilter(null)
    setMailboxFilter(null)
    setSelection(null)
  }

  function setModeKeywords() {
    setSearchMode('keywords')
    setGeminiOrderedIds(null)
    setGeminiError(null)
  }

  function setModeGemini() {
    setSearchMode('gemini')
    setGeminiOrderedIds(null)
    setGeminiError(null)
  }

  async function handleLogin(e: FormEvent) {
    e.preventDefault()
    setLoginError(null)
    setBusy(true)
    try {
      const auth = getFirebaseAuth()
      await signInWithEmailAndPassword(auth, email.trim(), password)
    } catch (err) {
      setLoginError(
        err instanceof Error ? err.message : 'Anmeldung fehlgeschlagen',
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleLogout() {
    const auth = getFirebaseAuth()
    await clearCachedInbox()
    await signOut(auth)
  }

  function selectFolder(folderId: string | null) {
    setSelectedFolderId(folderId)
    setShowSent(false)
    if (isCompactLayout) setFolderDrawerOpen(false)
  }

  function selectSent() {
    setShowSent(true)
    if (isCompactLayout) setFolderDrawerOpen(false)
  }

  if (!authReady) {
    return (
      <div className="shell">
        <p className="muted">{t("Lade…")}</p>
      </div>
    )
  }

  if (configError) {
    return (
      <div className="shell">
        <div className="app-brand app-brand--inline">
          <AppLogoMark className="app-logo--hero" />
          <h1>{t("HabMail")}</h1>
        </div>
        <p className="error">{translateText(configError)}</p>
        <p className="muted">{t("Lokal: ")}<code>{t(".env")}</code>{t(" mit ")}<code>{t("VITE_FIREBASE_*")}</code>{t(" (siehe")}{' '}
          <code>{t(".env.example")}</code>{t("). Auf ")}<strong>{t("Vercel")}</strong>{t(": unter Settings → Environment Variables dieselben Namen")}{' '}
          <strong>{t("exakt")}</strong>{t(" (Groß/Klein) anlegen, für")}{' '}
          <strong>{t("Production")}</strong>{t(" (und bei Preview-Deploys auch")}{' '}
          <strong>{t("Preview")}</strong>{t(") aktivieren, dann")}{' '}
          <strong>{t("Redeploy")}</strong>{t(" auslösen. In den Build-Logs erscheint bei fehlenden Keys eine Zeile ")}<code>{t("[habmail] Vercel-Build: …")}</code>.
        </p>
      </div>
    )
  }

  const werkbankLogin = (import.meta.env.VITE_FIREBASE_PROJECT_ID ?? '').startsWith(
    'werkbank',
  )

  if (!user) {
    return (
      <div className="shell narrow">
        <header className="top">
          <div className="app-brand">
            <AppLogoMark className="app-logo--hero" />
            <div className="app-brand-text">
              <h1>{translateText(werkbankLogin ? t("Werkbank Post") : t("HabMail"))}</h1>
              <p className="muted">
                {translateText(werkbankLogin
                  ? t("Dasselbe Konto wie bei Zeit und Büro")
                  : t("Anmeldung für Mitarbeitende"))}
              </p>
            </div>
          </div>
        </header>
        {/* Feste Anker, damit auch ein Agent sich anmelden kann — er findet
            Felder sonst nur über die Beschriftung, und die ist übersetzbar. */}
        <form
          className="card"
          onSubmit={handleLogin}
          name="habmail-login"
          data-testid="login-form"
        >
          <label htmlFor="login-email">{t("E-Mail")}<input
              id="login-email"
              name="email"
              type="email"
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              aria-label={t("E-Mail")}
              data-testid="login-email"
            />
          </label>
          <label htmlFor="login-password">{t("Passwort")}<input
              id="login-password"
              name="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              aria-label={t("Passwort")}
              data-testid="login-password"
            />
          </label>
          {loginError ? (
            <p className="error" role="alert" data-testid="login-error">
              {translateText(loginError)}
            </p>
          ) : null}
          <button type="submit" disabled={busy} data-testid="login-submit">
            {translateText(busy ? t("Bitte warten…") : t("Anmelden"))}
          </button>
        </form>
      </div>
    )
  }

  if (!ownerId) {
    return (
      <div className="shell narrow">
        <p className="muted">{t("Konto wird gelesen…")}</p>
      </div>
    )
  }

  if (postBlocked) {
    return (
      <div className="shell narrow">
        <header className="top">
          <h1>{translateText(werkbankLogin ? t("Werkbank Post") : t("HabMail"))}</h1>
        </header>
        <p>{translateText(postBlocked)}</p>
        <button type="button" onClick={() => void signOut(getFirebaseAuth())}>{t("Abmelden")}</button>
      </div>
    )
  }

  const folderSidebar = (
        <aside
          id="folder-drawer"
          className={[
            'folder-sidebar',
            isCompactLayout ? 'folder-sidebar--drawer' : '',
            isCompactLayout && folderDrawerOpen ? 'is-open' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          aria-label={t("Ordner")}
          aria-hidden={isCompactLayout ? !folderDrawerOpen : undefined}
        >
          <div className="folder-sidebar-head">
            <h2 className="folder-sidebar-title">{t("Ordner")}</h2>
            <div className="folder-sidebar-head-actions">
              {isCompactLayout ? (
                <button
                  type="button"
                  className="icon-btn folder-drawer-close"
                  aria-label={t("Ordnerliste schließen")}
                  onClick={() => setFolderDrawerOpen(false)}
                >
                  ×
                </button>
              ) : null}
            <button
              type="button"
              className="ghost small-btn"
              onClick={() => {
                setFolderActionError(null)
                setShowFolderModal(true)
              }}
            >{t("+ Ordner")}</button>
            </div>
          </div>
          {spansAllFolders ? (
            <p className="muted small folder-search-hint">{t("Suche oder Filter aktiv — es werden ")}<strong>{t("alle Ordner")}</strong>{t(" durchsucht; die Liste ist nicht nach Ordner gefiltert.")}</p>
          ) : null}
          {/*
            Auf dem Schirm ist das Ziehen der schnellste Weg und der Hinweis
            deshalb seine Zeile wert. Auf dem Handy stand hier dasselbe — nur
            dass Ziehen mit dem Finger gar nicht geht. Dort führt der Weg über
            den Ordner-Knopf an der Mail, und der braucht keine Erklärung.
          */}
          {!isCompactLayout ? (
            <p className="muted small folder-dnd-hint">{t("Unterhaltung am ")}<strong>{t("linken Griff")}</strong>{t(" der Karte ziehen und hier fallen lassen — oder den Ordner-Knopf an der Mail benutzen.")}</p>
          ) : null}
          <FolderNav
            tree={folderTree}
            selectedId={selectedFolderId}
            sentSelected={showSent}
            onSelectSent={selectSent}
            unreadByFolder={unreadByFolder}
            mailDropHighlightId={mailDropHighlightId}
            onSelect={selectFolder}
            onRequestRename={(node) => {
              setFolderActionError(null)
              setRenameFolderTarget({ id: node.id, name: node.name })
              setRenameFolderInput(node.name)
            }}
            onRequestDelete={(node) => {
              setFolderActionError(null)
              setDeleteFolderTarget({ id: node.id, name: node.name })
            }}
            inboxDragHandlers={{
              onDragEnter: handleMailDragEnterInbox,
              onDragOver: handleMailDragOverInbox,
              onDragLeave: handleMailDragLeaveInbox,
              onDrop: handleMailDropOnInbox,
            }}
            folderDragHandlers={{
              onDragEnter: handleMailDragEnterFolder,
              onDragOver: handleMailDragOverFolder,
              onDragLeave: handleMailDragLeaveFolder,
              onDrop: handleMailDropOnFolder,
            }}
          />
        </aside>
  )

  return (
    <div className="shell shell--wide">
      <header className={`bar bar--app${isCompactLayout ? ' bar--compact' : ''}`}>
        {isCompactLayout ? (
          <button
            type="button"
            className="icon-btn bar-menu-btn"
            aria-label={t("Ordner öffnen")}
            aria-expanded={folderDrawerOpen}
            aria-controls="folder-drawer"
            onClick={() => setFolderDrawerOpen((o) => !o)}
          >
            <span className="bar-menu-icon" aria-hidden>
              <span />
              <span />
              <span />
            </span>
          </button>
        ) : null}
        <div className="bar-text">
          <div className="app-brand app-brand--bar">
            <AppLogoMark className="app-logo--bar" />
            <h1>{t("HabMail")}</h1>
          </div>
        </div>
        <div className="bar-trail">
          {/* Auf breiten Schirmen neben dem Titel, auf dem Handy darunter in
              voller Breite — dort ist es die meistbenutzte Schaltfläche. */}
          <div className="segmented view-switch" role="group" aria-label={t("Ansicht")}>
            <button
              type="button"
              className={view === 'inbox' && inbox === 'team' ? 'active' : ''}
              onClick={() => { chooseInbox('team'); setView('inbox') }}
            >{t("Posteingang")}</button>
            {privateOwner !== null ? (
              <button
                type="button"
                data-testid="view-private"
                title={t("Ihr privater Posteingang. Nur Sie sehen ihn.")}
                className={view === 'inbox' && inbox === 'private' ? 'active' : ''}
                onClick={() => { chooseInbox('private'); setView('inbox') }}
              >{t("Privat")}</button>
            ) : null}
            <button
              type="button"
              className={view === 'accounting' ? 'active' : ''}
              onClick={() => { chooseInbox('team'); setView('accounting') }}
            >{t("Buchhaltung")}</button>
            <button
              type="button"
              data-testid="view-calendar"
              className={view === 'calendar' ? 'active' : ''}
              onClick={() => setView('calendar')}
            >{t("Kalender")}</button>
          </div>
          {/* Neben dem Kontozeichen, weil hier alles Persönliche sitzt. Auf
              dem Handy nur das Zeichen — der Text hätte dort keinen Platz,
              die Beschriftung bleibt für Vorleseprogramme erhalten. */}
          <button
            type="button"
            className="compose-btn"
            aria-label={t("Neue E-Mail schreiben")}
            title={t("Neue E-Mail schreiben (n)")}
            aria-keyshortcuts="n"
            data-testid="compose-new"
            onClick={() => openNewCompose()}
          >
            <span aria-hidden>✎</span>
            <span className="compose-btn-label">{t("Neue E-Mail")}</span>
          </button>
          <AccountMenu
            email={user.email ?? ''}
            databasePath={emailsPath}
            isAdmin={isAdmin}
            canManageMailboxes={mayManageMailboxes}
            onOpenMailboxes={() => setShowMailboxSettings(true)}
            onOpenSignatures={() => setShowSignatures(true)}
            onOpenNotifications={() => setShowNotifications(true)}
            onOpenUsers={() => setShowUserSettings(true)}
            onLogout={handleLogout}
          />
        </div>
      </header>

      {isCompactLayout && folderDrawerOpen ? (
        <div
          className="folder-drawer-backdrop"
          aria-hidden
          onClick={() => setFolderDrawerOpen(false)}
        />
      ) : null}

      {view === 'calendar' ? (
        // Der Kalender gehört der Person, nicht dem Posteingang — deshalb die
        // eigene Kennung und nicht die des Betriebs.
        <CalendarView
          uid={user.uid}
          draft={calendarDraft}
          eventId={calendarEditId}
          onDraftHandled={clearCalendarDraft}
        />
      ) : view === 'accounting' ? (
        <AccountingView rows={rows} uid={ownerId} />
      ) : (
      <div className={`app-body${isCompactLayout ? ' app-body--compact' : ''}`}>
        {translateText(folderSidebar)}

        <div className="app-main">
      {showSent && ownerId ? (
        <SentView
          key={ownerId}
          ownerId={ownerId}
          onForward={(row) => setCompose({ mode: 'forward', row })}
          onOpenImport={() => setShowMailboxSettings(true)}
        />
      ) : (
      <>
      {!(isCompactLayout && selectedThread) ? (
        <DayHero
          now={listNow}
          fresh={dayStats.fresh}
          open={dayStats.open}
          showSummary={selectedFolderId === null && !spansAllFolders && rows.length > 0}
        />
      ) : null}
      <div className={`inbox-split${selectedThread ? ' inbox-split--reading' : ''}`}>
      <div className="inbox-list-col">
      <section className="toolbar">
        <div className="search-row">
          <div
            className="mode-switch segmented"
            role="group"
            aria-label={t("Suchmodus")}
          >
            <button
              type="button"
              className={searchMode === 'keywords' ? 'active' : ''}
              onClick={setModeKeywords}
            >{t("Stichworte")}</button>
            <button
              type="button"
              className={searchMode === 'gemini' ? 'active' : ''}
              onClick={setModeGemini}
            >{t("KI")}</button>
          </div>
          <input
            type="search"
            className="search"
            placeholder={
              searchMode === 'keywords'
                ? t('Suchen …')
                : t('Frag die KI, z. B. Angebote von Mayer …')
            }
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={t("Suche")}
            onKeyDown={(e) => {
              if (
                searchMode === 'gemini' &&
                e.key === 'Enter' &&
                !geminiLoading
              ) {
                e.preventDefault()
                void runGeminiSearch()
              }
            }}
          />
          {searchMode === 'gemini' ? (
            <button
              type="button"
              className="ai-btn"
              disabled={geminiLoading || !query.trim()}
              onClick={() => void runGeminiSearch()}
            >
              {translateText(geminiLoading ? t("Suche…") : t("KI suchen"))}
            </button>
          ) : null}
        </div>

        {/* Kategorien, Postfächer und gespeicherte Filter braucht man selten —
            sie stehen zugeklappt, damit über der Liste nur die Suche bleibt. */}
        <details className="filter-more">
          <summary>
            {t("Filter")}
            {categoryFilter !== null || mailboxFilter !== null ? (
              <span className="filter-more-active">{t(" · aktiv")}</span>
            ) : null}
          </summary>
          <div className="filter-more-body">
            <div className="category-filter-block">
              <div
                className="category-chips"
                role="group"
                aria-label={t("Nach Kategorie filtern")}
              >
                <button
                  type="button"
                  className={`category-chip${categoryFilter === null ? ' active' : ''}`}
                  aria-pressed={categoryFilter === null}
                  onClick={() => setCategoryFilter(null)}
                >{t("Alle")}</button>
                {EMAIL_CATEGORIES.filter(
                  (id) => (categoryCounts.get(id) ?? 0) > 0 || categoryFilter === id,
                ).map((id) => (
                  <button
                    key={id}
                    type="button"
                    className={`category-chip${categoryFilter === id ? ' active' : ''}`}
                    aria-pressed={categoryFilter === id}
                    onClick={() => setCategoryFilter(categoryFilter === id ? null : id)}
                  >
                    {translateText(CATEGORY_LABELS[id])}
                    <span className="category-chip-count">{translateText(categoryCounts.get(id) ?? 0)}</span>
                  </button>
                ))}
              </div>

              {/*
                Nur bei mehreren Postfächern. „Postfächer verwalten“ und „Benutzer
                verwalten“ standen früher daneben und stehen jetzt im Kontomenü
                oben rechts — dort sind sie aus jeder Ansicht erreichbar, statt
                hier zwischen den Filtern Platz zu belegen.
              */}
              {/*
                Als Knopfreihe wie die Kategorien, nicht als Auswahlfeld: mit
                mehreren Postfächern ist das die Frage, die man am häufigsten
                stellt („was kam bei Firma A rein?“), und ein aufklappendes Feld
                versteckt gerade die Antwort. Erscheint erst ab zwei Postfächern.
              */}
              {knownMailboxIds.length > 1 ? (
                <div className="mailbox-filter-row" role="group" aria-label={t("Postfach")}>
                  <button
                    type="button"
                    className={`category-chip${mailboxFilter === null ? ' active' : ''}`}
                    aria-pressed={mailboxFilter === null}
                    onClick={() => setMailboxFilter(null)}
                  >{t("Alle Postfächer")}</button>
                  {knownMailboxIds.map((id) => (
                    <button
                      key={id}
                      type="button"
                      className={`category-chip${mailboxFilter === id ? ' active' : ''}`}
                      aria-pressed={mailboxFilter === id}
                      onClick={() => setMailboxFilter(mailboxFilter === id ? null : id)}
                    >
                      {translateText(mailboxLabel(id))}
                      <span className="category-chip-count">{translateText(mailboxCounts.get(id) ?? 0)}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="saved-filters-block">
              <div className="saved-filters-actions">
                <button
                  type="button"
                  className="ghost small-btn"
                  onClick={() => setShowSaveFilterForm((v) => !v)}
                >
                  {translateText(showSaveFilterForm ? t("Abbrechen") : t("Filter speichern"))}
                </button>
                {filterFeedback ? (
                  <span className="muted small">{translateText(filterFeedback)}</span>
                ) : null}
              </div>
              {showSaveFilterForm ? (
                <div className="save-filter-form card">
                  <label className="save-filter-label">{t("Name")}<input
                      type="text"
                      value={saveFilterName}
                      onChange={(e) => setSaveFilterName(e.target.value)}
                      placeholder={query.trim().slice(0, 48) || 'Kurzer Name'}
                      maxLength={80}
                    />
                  </label>
                  <p className="muted small save-filter-preview">{t("Übernimmt:")}{' '}
                    <strong>{translateText(searchMode === 'gemini' ? t("KI") : t("Stichworte"))}</strong>{' '}
                    — „{translateText(query.trim().slice(0, 120))}
                    {translateText(query.trim().length > 120 ? '…' : '')}“
                  </p>
                  <button
                    type="button"
                    disabled={!query.trim()}
                    onClick={saveCurrentFilter}
                  >{t("Speichern")}</button>
                </div>
              ) : null}
              {savedFilters.length > 0 ? (
                <div className="saved-filters-chips">
                  <span className="muted small chips-label">{t("Gespeichert:")}</span>
                  <ul className="chips" aria-label={t("Gespeicherte Filter")}>
                    {savedFilters.map((f) => (
                      <li key={f.id} className="chip-wrap">
                        <button
                          type="button"
                          className="chip"
                          title={`${f.mode === 'gemini' ? 'KI' : 'Stichworte'}: ${f.query}`}
                          onClick={() => void applySavedFilter(f)}
                        >
                          <span className="chip-mode">
                            {translateText(f.mode === 'gemini' ? t("KI") : t("SW"))}
                          </span>
                          {translateText(f.name)}
                        </button>
                        <button
                          type="button"
                          className="chip-remove"
                          aria-label={tFormat("Filter {0} löschen", f.name)}
                          onClick={() => deleteSavedFilter(f.id)}
                        >
                          ×
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          </div>
        </details>

        {geminiError ? <p className="error">{translateText(geminiError)}</p> : null}
        {rtdbListenError ? (
          <p className="error" role="alert">{t("Realtime Database: ")}{translateText(rtdbListenError)}{t(" — prüfe die")}{' '}
            <strong>{t("Security Rules")}</strong>{t(" und ob der Pfad stimmt.")}</p>
        ) : null}
        {folderActionError ? (
          <p className="error" role="alert">
            {translateText(folderActionError)}
          </p>
        ) : null}
        {spansAllFolders ? (
          <span className="muted small">
            {translateText(displayThreads.length)}{t(" Unterhaltung")}{translateText(displayThreads.length === 1 ? '' : t("en"))}
            {translateText(threadListTotalMessages > displayThreads.length
              ? tFormat(" · {0} Nachrichten", threadListTotalMessages)
              : null)}
            {' '}{t("(alle Ordner)")}
            {' · '}
            <button type="button" className="link-btn" onClick={backToToday}>
              {t("Zurück zu heute")}
            </button>
          </span>
        ) : null}
      </section>

      {showInboxTabs ? (
        <div className="inbox-tabs" role="group" aria-label={t("Bereiche im Posteingang")}>
          {INBOX_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              className={`inbox-tab${inboxTab === tab ? ' active' : ''}`}
              aria-pressed={inboxTab === tab}
              onClick={() => pickInboxTab(tab)}
            >
              {t(INBOX_TAB_LABELS[tab])}
              <span className="inbox-tab-count">{inboxTabCounts[tab]}</span>
            </button>
          ))}
        </div>
      ) : null}

      <ul className="mail-rows" aria-label={t("Unterhaltungen")}>
        {browsedThreads.map((thread, index) => {
          const key = threadKey(thread)
          const dragPayload = stringifyThreadDragPayload(
            thread.membersAsc.map((r) => r.id),
          )
          return (
            <Fragment key={key}>
            {index === 0 && firstOlderIndex > 0 ? (
              <li className="mail-section" aria-hidden>{t("Heute")}</li>
            ) : null}
            {index === firstOlderIndex ? (
              <li className="mail-section mail-section--older">
                {olderAllOpen ? (
                  <>
                    <span className="mail-section-title">{t("Noch offen")}</span>
                    <span className="mail-section-hint">{t("Ungelesen und wichtig – bleibt hier, bis du es erledigst.")}</span>
                  </>
                ) : (
                  <span className="mail-section-title">{t("Von früher")}</span>
                )}
              </li>
            ) : null}
            <li
              data-thread-key={key}
              data-arrived={arrivedIds.has(thread.membersDesc[0].id) ? '' : undefined}
              draggable={!isCompactLayout && moveBusyKey !== key}
              onDragStart={(e) => {
                habmailThreadDragSessionActive = true
                e.dataTransfer.effectAllowed = 'copyMove'
                e.dataTransfer.setData('text/plain', dragPayload)
                e.dataTransfer.setData(HABMAIL_THREAD_DRAG_MIME, dragPayload)
                setMailDropHighlightId(null)
              }}
              onDragEnd={() => {
                habmailThreadDragSessionActive = false
                setMailDropHighlightId(null)
              }}
            >
              <MailRow
                thread={thread}
                selected={index === selectedIndex}
                now={listNow}
                onOpen={() => openThread(index)}
              />
            </li>
            </Fragment>
          )
        })}
      </ul>

      {browsedThreads.length === 0 && !rtdbListenError ? (
        <div className="empty-block muted">
          {searchMode === 'gemini' && geminiOrderedIds?.length === 0 ? (
            <p>{t("Keine Treffer laut KI.")}</p>
          ) : spansAllFolders && displayThreads.length === 0 ? (
            <p>{t("Keine Treffer mit der aktuellen Suche.")}</p>
          ) : rows.length === 0 ? (
            <>
              <p>
                <strong>{t("Noch keine Mails.")}</strong>{t(" Dein Bereich in der Datenbank:")}{' '}
                <code>{translateText(emailsPath)}</code>
              </p>
              <ul className="hint-list">
                <li>{t("Noch kein Postfach hinterlegt? Oben rechts über das Kontozeichen → ")}<strong>{t("Postfächer verwalten")}</strong>{t(" eines anlegen. Ohne IMAP-Server wird von dort nicht abgeholt.")}</li>
                <li>{t("Abgeholt wird alle fünf Minuten. Nach dem Anlegen dauert der erste Durchlauf also einen Moment.")}</li>
                <li>
                  <strong>{t("Regeln eingespielt?")}</strong>{t(" Ohne die aktuellen Regeln aus dem Repo darf niemand seinen eigenen Bereich lesen:")}{' '}
                  <code>{t("firebase deploy --only database")}</code>.
                </li>
              </ul>
            </>
          ) : showInboxTabs && rows.length > 0 ? (
            <div className="meadow-empty">
              <p className="meadow-empty-title">{t("Alles erledigt.")}</p>
              <p>{t("Neue Mails erscheinen hier, sobald sie ankommen.")}</p>
              {filedCount > 0 ? (
                <p className="meadow-empty-hint">
                  {tFormat("{0} ältere Mails liegen in deinen Ordnern – Suche und Filter finden sie.", filedCount)}
                </p>
              ) : null}
            </div>
          ) : !spansAllFolders && rows.length > 0 ? (
            <p>{t("So leer hier …")}</p>
          ) : (
            <p>{t("Keine Einträge.")}</p>
          )}
        </div>
      ) : null}
      {!isCompactLayout && browsedThreads.length > 0 ? (
        <p className="kbd-hints">
          <span><kbd>J</kbd> <kbd>K</kbd> {t("wechseln")}</span>
          <span><kbd>E</kbd> {t("erledigt")}</span>
          <span><kbd>R</kbd> {t("antworten")}</span>
          <span><kbd>N</kbd> {t("neue Mail")}</span>
        </p>
      ) : null}
      </div>

      {selectedThread ? (
        <div className="inbox-reader-col">
          {isCompactLayout ? (
            <button type="button" className="ghost reader-back" onClick={() => setSelection(null)}>
              <span aria-hidden>‹</span> {t("Zurück")}
            </button>
          ) : null}
          <MailReader
            key={threadKey(selectedThread)}
            thread={selectedThread}
            onMarkInteracted={() => void markThreadRead(selectedThread)}
            onMarkUnread={() => void markThreadUnread(selectedThread)}
            onRequestDelete={() => {
              setFolderActionError(null)
              setThreadDeleteTarget(selectedThread)
            }}
            onRequestMove={() => {
              setFolderActionError(null)
              setMoveTarget(selectedThread)
            }}
            onFile={() => void fileThread(selectedThread)}
            fileTarget={
              selectedThread.membersDesc.find((r) => r.suggestedFolder)?.suggestedFolder ?? null
            }
            onReply={() => setCompose({ mode: 'reply', row: selectedThread.membersDesc[0] })}
            onForward={() => setCompose({ mode: 'forward', row: selectedThread.membersDesc[0] })}
            calendarEvents={calendarEvents}
            onOpenCalendar={showCalendar}
            mailHtmlPath={mailHtmlPath}
            composer={
              user && ownerId && inlineComposeRowId !== null &&
              selectedThread.membersAsc.some((r) => r.id === inlineComposeRowId) ? (
                <SendMailModal
                  inline
                  compose={compose}
                  user={user}
                  ownerId={ownerId}
                  rows={rows}
                  onClose={() => setCompose(null)}
                  onSent={announceSent}
                />
              ) : null
            }
          />
        </div>
      ) : null}
      </div>
      </>
      )}

        </div>
      </div>
      )}

      <MorningScreen
        open={morning.open}
        now={listNow}
        name={greetingName(user.displayName, user.email)}
        stats={inboxReady ? { fresh: dayStats.fresh, open: dayStats.open, filed: morning.filed } : null}
        events={calendarEvents}
        onDone={dismissMorning}
      />

      <ToastRegion toaster={toaster} className="toast-region">
        {() => (
          <Toast className="toast">
            <svg className="toast-check" viewBox="0 0 20 20" aria-hidden>
              <circle cx="10" cy="10" r="9" />
              <path d="M6 10.4l2.6 2.6L14 7.6" />
            </svg>
            <ToastTitle className="toast-title" />
            <ToastAction className="toast-action" />
            <ToastClose className="toast-close" aria-label={t('Schließen')}>
              ×
            </ToastClose>
          </Toast>
        )}
      </ToastRegion>

      {moveTarget ? (
        <MoveToFolderSheet
          folders={folderTree}
          currentFolderId={threadHeadFolderId(moveTarget)}
          subject={moveTarget.membersDesc[0].subject}
          busy={moveBusyKey !== null}
          error={folderActionError}
          onClose={() => {
            setFolderActionError(null)
            setMoveTarget(null)
          }}
          onMove={(folderId) => {
            const thread = moveTarget
            void (async () => {
              // Nur schließen, wenn es geklappt hat — sonst stünde die
              // Fehlermeldung hinter einem Fenster, das sich gerade
              // geschlossen hat.
              if (await moveThreadToFolder(thread, folderId)) setMoveTarget(null)
            })()
          }}
        />
      ) : null}

      {renameFolderTarget ? (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="rename-folder-title"
          onClick={() => !folderOpsBusy && setRenameFolderTarget(null)}
        >
          <div
            className="modal card"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="rename-folder-title">{t("Ordner umbenennen")}</h3>
            <p className="muted small">
              „{translateText(renameFolderTarget.name)}“
            </p>
            <label className="folder-modal-label">{t("Neuer Name")}<input
                type="text"
                value={renameFolderInput}
                onChange={(e) => setRenameFolderInput(e.target.value)}
                maxLength={120}
                autoFocus
              />
            </label>
            <div className="modal-actions">
              <button
                type="button"
                className="ghost"
                disabled={folderOpsBusy}
                onClick={() => setRenameFolderTarget(null)}
              >{t("Abbrechen")}</button>
              <button
                type="button"
                disabled={
                  folderOpsBusy || !renameFolderInput.trim()
                }
                onClick={() =>
                  void renameMailFolder(
                    renameFolderTarget.id,
                    renameFolderInput,
                  )
                }
              >{t("Speichern")}</button>
            </div>
          </div>
        </div>
      ) : null}

      {threadDeleteTarget ? (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-thread-title"
          onClick={() => !deleteThreadBusy && setThreadDeleteTarget(null)}
        >
          <div
            className="modal card"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="delete-thread-title">{t("Unterhaltung löschen?")}</h3>
            <p className="muted small">
              <strong>
                {translateText(threadDeleteTarget.membersDesc[0].subject || '(Ohne Betreff)')}
              </strong>{' '}
              —{' '}
              {translateText(threadDeleteTarget.membersAsc.length === 1
                ? t("Diese Nachricht wird")
                : tFormat("Alle {0} Nachrichten in diesem Verlauf werden", threadDeleteTarget.membersAsc.length))}{' '}{t("dauerhaft aus der Datenbank entfernt.")}</p>
            <div className="modal-actions">
              <button
                type="button"
                className="ghost"
                disabled={deleteThreadBusy}
                onClick={() => setThreadDeleteTarget(null)}
              >{t("Abbrechen")}</button>
              <button
                type="button"
                className="btn-danger"
                disabled={deleteThreadBusy}
                onClick={() =>
                  void deleteThreadFromDb(threadDeleteTarget)
                }
              >{t("Löschen")}</button>
            </div>
          </div>
        </div>
      ) : null}

      {deleteFolderTarget ? (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-folder-title"
          onClick={() => !folderOpsBusy && setDeleteFolderTarget(null)}
        >
          <div
            className="modal card"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="delete-folder-title">{t("Ordner löschen?")}</h3>
            <p className="muted small">
              <strong>{translateText(deleteFolderTarget.name)}</strong>{t(" wird entfernt — inklusive aller ")}<strong>{t("Unterordner")}</strong>{t(". E-Mails aus diesen Ordnern werden in den ")}<strong>{t("Posteingang")}</strong>{t(" verschoben.")}</p>
            <div className="modal-actions">
              <button
                type="button"
                className="ghost"
                disabled={folderOpsBusy}
                onClick={() => setDeleteFolderTarget(null)}
              >{t("Abbrechen")}</button>
              <button
                type="button"
                className="btn-danger"
                disabled={folderOpsBusy}
                onClick={() => void deleteMailFolder(deleteFolderTarget.id)}
              >{t("Löschen")}</button>
            </div>
          </div>
        </div>
      ) : null}

      {showFolderModal ? (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="folder-modal-title"
          onClick={() => setShowFolderModal(false)}
        >
          <div
            className="modal card"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="folder-modal-title">{t("Neuer Ordner")}</h3>
            <p className="muted small">{t("Ordner sind für alle angemeldeten Nutzer gleich (Realtime Database:")}<code>{t(" mailFolders")}</code>).
            </p>
            <label className="folder-modal-label">{t("Name")}<input
                type="text"
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                maxLength={120}
                autoFocus
                placeholder={t("z. B. Rechnungen")}
              />
            </label>
            <label className="folder-modal-label">{t("Übergeordnet")}<select
                value={newFolderParentId ?? ''}
                onChange={(e) =>
                  setNewFolderParentId(e.target.value || null)
                }
              >
                <option value="">{t("(Oberste Ebene)")}</option>
                {flattenFolderOptions(folderTree).map((opt) =>
                  opt.id ? (
                    <option key={opt.id} value={opt.id}>
                      {translateText(opt.label)}
                    </option>
                  ) : null,
                )}
              </select>
            </label>
            <div className="modal-actions">
              <button
                type="button"
                className="ghost"
                onClick={() => setShowFolderModal(false)}
              >{t("Abbrechen")}</button>
              <button
                type="button"
                disabled={!newFolderName.trim()}
                onClick={() => void createMailFolder()}
              >{t("Anlegen")}</button>
            </div>
          </div>
        </div>
      ) : null}

      {showMailboxSettings && user ? (
        <MailboxSettings
          user={user}
          ownerId={ownerId}
          onClose={() => setShowMailboxSettings(false)}
        />
      ) : null}

      {showNotifications && user ? (
        <NotificationSettings ownerId={ownerId} onClose={() => setShowNotifications(false)} />
      ) : null}

      {showSignatures && user ? (
        <SignatureSettings
          user={user}
          ownerId={ownerId}
          onClose={() => setShowSignatures(false)}
        />
      ) : null}

      {showUserSettings && user && isAdmin ? (
        <UserSettings currentUser={user} onClose={() => setShowUserSettings(false)} />
      ) : null}

      <SendMailModal
        compose={inlineComposeRowId === null ? compose : null}
        user={user}
        ownerId={ownerId}
        rows={rows}
        onClose={() => setCompose(null)}
        onSent={announceSent}
      />
    </div>
  )
}
