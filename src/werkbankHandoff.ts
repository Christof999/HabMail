import { signInWithCustomToken, type Auth } from 'firebase/auth'

/**
 * Werkbank Büro öffnet Post mit `#werkbank=<Custom-Token>`, damit niemand sich
 * ein zweites Mal anmelden muss. Das Fragment geht an keinen Server; es wird
 * sofort aus der Adresse genommen, damit es weder im Verlauf noch in einem
 * kopierten Link landet.
 */
export async function takeWerkbankHandoff(auth: Auth): Promise<void> {
  const token = new URLSearchParams(window.location.hash.slice(1)).get('werkbank')
  if (!token) return
  history.replaceState(history.state, '', window.location.pathname + window.location.search)
  await signInWithCustomToken(auth, token)
}

/** `?mail=<id>` aus Werkbank Büro: diese Mail aufschlagen. */
export function linkedMailId(): string | null {
  return new URLSearchParams(window.location.search).get('mail')
}

/** Nach dem Aufschlagen: Der Parameter soll beim Neuladen nicht wieder dieselbe Mail öffnen. */
export function forgetMailLink(): void {
  const url = new URL(window.location.href)
  url.searchParams.delete('mail')
  history.replaceState(history.state, '', url.pathname + url.search + url.hash)
}
