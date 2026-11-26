/**
 * Webadressen und Mailadressen in Mailtext anklickbar machen.
 *
 * Outlook schreibt Links im Klartext als `facebook<https://facebook.com/>`:
 * sichtbarer Text, dahinter die Adresse in spitzen Klammern. Daraus wird ein
 * Link mit dem Wort davor — die Adresse selbst ist dann nur noch Ballast.
 */
export type TextSegment = { text: string; href?: string }

const LINK = new RegExp(
  [
    // 1: Wort direkt vor <Adresse>, 2: die Adresse
    String.raw`([^\s<>]+)<((?:https?:\/\/|mailto:)[^\s<>]+)>`,
    // 3: Adresse in spitzen Klammern ohne Wort davor
    String.raw`<((?:https?:\/\/|mailto:)[^\s<>]+)>`,
    // 4: freistehende Webadresse
    String.raw`((?:https?:\/\/|www\.)[^\s<>"]+)`,
    // 5: Mailadresse
    String.raw`([A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})`,
  ].join('|'),
  'g',
)

/** Satzzeichen am Ende gehören fast nie zur Adresse. */
function trimTrailing(url: string): { url: string; rest: string } {
  const match = /[.,;:!?)\]]+$/.exec(url)
  if (match === null) return { url, rest: '' }
  return { url: url.slice(0, match.index), rest: match[0] }
}

function cleanHref(raw: string): string | null {
  const href = raw.startsWith('www.') ? `https://${raw}` : raw
  // Outlook hängt gern ein kodiertes Leerzeichen an: mailto:a@b.de%20
  const tidy = href.replace(/(%20)+$/i, '')
  return /^(https?:\/\/[^\s]+|mailto:[^\s]+)$/i.test(tidy) ? tidy : null
}

export function linkSegments(text: string): TextSegment[] {
  const out: TextSegment[] = []
  let last = 0
  const push = (segment: TextSegment) => {
    if (segment.text === '') return
    const prev = out[out.length - 1]
    if (prev !== undefined && prev.href === undefined && segment.href === undefined) prev.text += segment.text
    else out.push(segment)
  }

  for (const match of text.matchAll(LINK)) {
    const at = match.index ?? 0
    push({ text: text.slice(last, at) })
    last = at + match[0].length

    if (match[2] !== undefined) {
      const href = cleanHref(match[2])
      // Steht die Adresse ohnehin schon als Wort davor, reicht das Wort.
      push(href === null ? { text: match[0] } : { text: match[1], href })
    } else if (match[3] !== undefined) {
      const href = cleanHref(match[3])
      // „adresse <mailto:adresse>": die Adresse steht schon als Link davor.
      const [beforeLink, between] = out.slice(-2)
      if (href !== null && beforeLink?.href === href && between?.href === undefined && between.text.trim() === '') {
        out.pop()
        continue
      }
      push(href === null ? { text: match[0] } : { text: href.replace(/^mailto:/i, ''), href })
    } else if (match[4] !== undefined) {
      const { url, rest } = trimTrailing(match[4])
      const href = cleanHref(url)
      push(href === null ? { text: url } : { text: url, href })
      push({ text: rest })
    } else if (match[5] !== undefined) {
      push({ text: match[5], href: `mailto:${match[5]}` })
    }
  }
  push({ text: text.slice(last) })
  return out
}
