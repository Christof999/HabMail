import { Dialog, DialogContent, DialogTitle } from '@ui-sdk/react/dialog'
import { eventsOnDay, formatTime, startOfDay, type CalendarEvent } from './calendar'
import { greeting } from './greeting'
import { getLocale, t, tFormat } from './i18n'
import { translateText } from './languageSession'

/**
 * Der erste Blick des Tages. Beim ersten Öffnen — oder wenn die App über
 * Mitternacht offen war, beim Zurückkehren — steht statt der Liste erst die
 * Wiese im Morgenlicht: wer begrüßt wird, was über Nacht kam, was aufgeräumt
 * wurde und was heute im Kalender steht. Ein Tipp, und der Tag beginnt.
 *
 * Solange der Posteingang noch lädt, stehen die Zahlen leer da und kommen
 * nach, statt dass der Bildschirm wartet.
 */
export type MorningStats = {
  /** Unterhaltungen von heute im Posteingang. */
  fresh: number
  /** Von früher, ungelesen und wichtig — bleiben stehen. */
  open: number
  /** Vom Aufräumen abgelegt; `null`, solange es noch läuft oder nicht lief. */
  filed: number | null
}

type Props = {
  open: boolean
  now: number
  name: string | null
  /** `null`, solange der Posteingang noch nicht da ist. */
  stats: MorningStats | null
  events: CalendarEvent[]
  onDone: () => void
}

export function MorningScreen({ open, now, name, stats, events, onDone }: Props) {
  const date = new Intl.DateTimeFormat(getLocale(), { weekday: 'long', day: 'numeric', month: 'long' }).format(now)
  const hour = new Date(now).getHours()
  const hello = greeting(hour)
  const todays = eventsOnDay(events, startOfDay(new Date(now))).sort((a, b) => a.start - b.start)
  const upcoming = todays.filter((e) => e.end > now).slice(0, 3)
  const headline = stats === null ? null : summary(stats, hour)

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onDone())} presentation="dialog">
      <DialogContent className="morning" data-testid="morning-screen" onClick={onDone}>
        <div className="morning-sky" aria-hidden />
        <div className="morning-sun" aria-hidden />
        <div className="morning-body" onClick={(e) => e.stopPropagation()}>
          <p className="morning-date">{date}</p>
          <DialogTitle render={<h2 className="morning-greeting" />}>
            {name === null ? hello : tFormat('{0}, {1}', hello, translateText(name))}
          </DialogTitle>
          <p className="morning-lead" data-ready={headline === null ? undefined : ''}>
            {headline ?? ' '}
          </p>

          <ul className="morning-stats" aria-label={t('Dein Posteingang')}>
            <Stat value={stats?.fresh} label={t('neu heute')} />
            <Stat value={stats?.open} label={t('noch offen')} />
            <Stat value={todays.length} label={todays.length === 1 ? t('Termin heute') : t('Termine heute')} />
          </ul>

          {upcoming.length > 0 ? (
            <section className="morning-agenda" aria-label={t('Heute im Kalender')}>
              <h3>{t('Heute im Kalender')}</h3>
              <ul>
                {upcoming.map((e) => (
                  <li key={e.id}>
                    <span className="morning-agenda-time">{e.allDay ? t('Ganztägig') : formatTime(e.start)}</span>
                    <span className="morning-agenda-title">
                      {translateText(e.title)}
                      {e.location ? <span className="morning-agenda-place"> · {translateText(e.location)}</span> : null}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <button type="button" className="morning-go" onClick={onDone} autoFocus>
            {t('Los geht’s')}
            <span aria-hidden>→</span>
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function Stat({ value, label }: { value: number | undefined; label: string }) {
  return (
    <li className="morning-stat" data-ready={value === undefined ? undefined : ''}>
      <span className="morning-stat-value">{value === undefined ? '–' : value}</span>
      <span className="morning-stat-label">{label}</span>
    </li>
  )
}

function summary({ fresh, open, filed }: MorningStats, hour: number): string {
  if (filed !== null && filed > 0) {
    return filed === 1
      ? t('Eine ältere Unterhaltung liegt schon in ihrem Ordner. Frisch aufgeräumt.')
      : tFormat('{0} ältere Unterhaltungen liegen schon in ihren Ordnern. Frisch aufgeräumt.', filed)
  }
  if (fresh === 0 && open === 0) return t('Grüne Wiese – nichts wartet auf dich.')
  // Wer erst nachmittags zum ersten Mal hereinschaut, hat keine Nacht hinter sich.
  const overnight = hour < 11
  if (fresh === 0) return overnight ? t('Über Nacht kam nichts Neues.') : t('Heute kam noch nichts Neues.')
  if (fresh === 1) return overnight ? t('Über Nacht kam eine neue Unterhaltung.') : t('Heute kam bisher eine neue Unterhaltung.')
  return tFormat(overnight ? 'Über Nacht kamen {0} neue Unterhaltungen.' : 'Heute kamen bisher {0} neue Unterhaltungen.', fresh)
}
