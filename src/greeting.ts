import { t } from './i18n'

/** Die Begrüßung zur Tageszeit — im Tageskopf und am Morgen. */
export function greeting(hour: number): string {
  if (hour < 5) return t('Gute Nacht')
  if (hour < 11) return t('Guten Morgen')
  if (hour < 18) return t('Guten Tag')
  return t('Guten Abend')
}
