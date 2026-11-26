/**
 * Die Zeitangabe rechts in einer Zeile des Posteingangs: so kurz wie möglich,
 * so genau wie nötig. Heute die Uhrzeit, gestern „Gestern", in dieser Woche
 * der Wochentag, sonst das Datum.
 */
export function listTime(at: number, now: number, locale: string): string {
  if (!Number.isFinite(at) || at <= 0) return ''
  const day = (ms: number) => {
    const d = new Date(ms)
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  }
  const days = Math.round((day(now) - day(at)) / 86_400_000)
  const date = new Date(at)
  if (days <= 0) {
    return date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
  }
  if (days === 1) return 'Gestern'
  if (days < 7) return date.toLocaleDateString(locale, { weekday: 'short' })
  const sameYear = new Date(now).getFullYear() === date.getFullYear()
  return date.toLocaleDateString(
    locale,
    sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' },
  )
}
