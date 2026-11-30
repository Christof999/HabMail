import { getLocale, t, tFormat } from './i18n'

function greeting(hour: number): string {
  if (hour < 5) return t('Gute Nacht')
  if (hour < 11) return t('Guten Morgen')
  if (hour < 18) return t('Guten Tag')
  return t('Guten Abend')
}

/**
 * Der Kopf über dem Posteingang: welcher Tag ist, und was er bisher gebracht
 * hat. Steht ohne eigene Fläche direkt auf dem Hintergrundbild.
 */
export function DayHero({
  now,
  fresh,
  open,
  showSummary,
}: {
  now: number
  fresh: number
  open: number
  showSummary: boolean
}) {
  const date = new Intl.DateTimeFormat(getLocale(), {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(now)
  const parts = [
    fresh > 0 ? tFormat(fresh === 1 ? '{0} neue Unterhaltung heute' : '{0} neue Unterhaltungen heute', fresh) : null,
    open > 0 ? tFormat('{0} noch offen', open) : null,
  ].filter((p) => p !== null)
  return (
    <div className="day-hero">
      <p className="day-hero-date">{date}</p>
      <h2 className="day-hero-greeting">{greeting(new Date(now).getHours())}</h2>
      {showSummary ? (
        <p className="day-hero-summary">
          {parts.length > 0 ? parts.join(' · ') : t('Grüne Wiese – nichts Neues im Posteingang.')}
        </p>
      ) : null}
    </div>
  )
}
