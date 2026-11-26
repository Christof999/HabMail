import { tFormat, t } from './i18n'

import { useEffect, useMemo, useRef, useState } from 'react'
import { get, ref } from 'firebase/database'
import { getFirebaseDb } from './firebase'
import { splitMailText } from './mailText'
import { linkSegments } from './mailLinks'
import { cidReferences, replaceCidSources, resolveCids } from './inlineImages'
import { attachmentMimeType, loadAttachmentData } from './attachments'
import type { EmailAttachment, EmailRow } from './types'

type Props = {
  row: EmailRow
  /** Wo die HTML-Fassungen liegen; leer = nur Klartext. */
  htmlRoot: string
}

/**
 * Der Inhalt einer Mail: die HTML-Fassung, wenn es eine gibt, sonst der
 * Klartext. In beiden Fällen ist der zitierte Verlauf erst eingeklappt.
 */
export function MailBody({ row, htmlRoot }: Props) {
  const [html, setHtml] = useState<string | null>(null)
  const [htmlFailed, setHtmlFailed] = useState(false)
  const wantsHtml = row.hasHtml === true && htmlRoot !== ''

  useEffect(() => {
    if (!wantsHtml) return
    let active = true
    get(ref(getFirebaseDb(), `${htmlRoot}/${row.id}`))
      .then((snap) => {
        if (!active) return
        const value: unknown = snap.val()
        if (typeof value === 'string' && value.trim() !== '') setHtml(value)
        else setHtmlFailed(true)
      })
      .catch(() => {
        if (active) setHtmlFailed(true)
      })
    return () => {
      active = false
    }
  }, [wantsHtml, htmlRoot, row.id])

  if (wantsHtml && !htmlFailed) {
    return html === null ? (
      <p className="muted small">{t('Lädt …')}</p>
    ) : (
      <HtmlMail html={html} title={row.subject} attachments={row.attachments ?? []} />
    )
  }
  return <PlainMail text={row.originalBody} />
}

function PlainMail({ text }: { text: string }) {
  const [showQuoted, setShowQuoted] = useState(false)
  const { main, quoted } = useMemo(() => splitMailText(text || ''), [text])
  const quotedLines = quoted === '' ? 0 : quoted.split('\n').length

  return (
    <div className="mail-text">
      <div className="mail-text-main"><LinkedText text={main || '—'} /></div>
      {quoted === '' ? null : (
        <>
          <button
            type="button"
            className="mail-quote-toggle"
            aria-expanded={showQuoted}
            onClick={() => setShowQuoted((v) => !v)}
          >
            <span className="mail-quote-dots" aria-hidden>
              ···
            </span>
            {showQuoted
              ? t('Verlauf ausblenden')
              : tFormat('Verlauf anzeigen ({0} Zeilen)', quotedLines)}
          </button>
          {showQuoted ? <div className="mail-text-quoted"><LinkedText text={quoted} /></div> : null}
        </>
      )}
    </div>
  )
}

/** Klartext mit anklickbaren Web- und Mailadressen. */
function LinkedText({ text }: { text: string }) {
  const segments = useMemo(() => linkSegments(text), [text])
  return (
    <>
      {segments.map((s, i) =>
        s.href === undefined ? (
          s.text
        ) : (
          <a key={i} href={s.href} target="_blank" rel="noopener noreferrer">
            {s.text}
          </a>
        ),
      )}
    </>
  )
}

/**
 * Freistehende Adressen im HTML-Text zu Links machen. Was schon in einem
 * Link, einem Skript- oder Stilblock steht, bleibt unberührt.
 */
function linkifyHtmlText(body: HTMLElement) {
  const doc = body.ownerDocument
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest('a, script, style, textarea') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  })
  const texts: Text[] = []
  for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) texts.push(n as Text)
  for (const node of texts) {
    const segments = linkSegments(node.data)
    if (!segments.some((s) => s.href !== undefined)) continue
    const fragment = doc.createDocumentFragment()
    for (const s of segments) {
      if (s.href === undefined) {
        fragment.append(s.text)
        continue
      }
      const a = doc.createElement('a')
      a.href = s.href
      a.rel = 'noopener noreferrer'
      a.textContent = s.text
      fragment.append(a)
    }
    node.replaceWith(fragment)
  }
}

/**
 * Inline-Bilder (`cid:`) aus den Anhängen laden, als data:-Adressen —
 * der Rahmen lässt nur die zu. Was sich nicht laden lässt, bleibt leer
 * statt den Rest aufzuhalten.
 */
function useInlineImages(html: string, attachments: readonly EmailAttachment[]) {
  const [urls, setUrls] = useState<ReadonlyMap<string, string>>(new Map())
  useEffect(() => {
    const wanted = [...resolveCids(cidReferences(html), attachments)].map(([cid, index]) => ({
      cid,
      attachment: attachments[index],
    }))
    if (wanted.length === 0) return
    let active = true
    void Promise.all(
      wanted.map(({ cid, attachment }) =>
        loadAttachmentData(attachment).then(
          (data) => [cid, `data:${attachmentMimeType(attachment)};base64,${data}`] as const,
          () => null,
        ),
      ),
    ).then((pairs) => {
      if (!active) return
      setUrls(new Map(pairs.filter((p) => p !== null)))
    })
    return () => {
      active = false
    }
  }, [html, attachments])
  return urls
}

/*
 * Fremdes HTML läuft in einem Rahmen ohne Skripte und ohne Formulare.
 * allow-same-origin ist nur da, damit die Höhe messbar ist — ohne allow-scripts
 * kann der Inhalt damit nichts anfangen. Bilder von fremden Servern sind
 * Zählpixel, bis jemand sie ausdrücklich lädt.
 */
const QUOTE_SELECTORS = [
  '.gmail_quote',
  'blockquote[type="cite"]',
  '.moz-cite-prefix',
  '#divRplyFwdMsg',
  '#divRplyFwdMsg ~ *',
  '#appendonsend ~ *',
  '.yahoo_quoted',
]

function HtmlMail({
  html,
  title,
  attachments,
}: {
  html: string
  title: string
  attachments: readonly EmailAttachment[]
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const inlineUrls = useInlineImages(html, attachments)
  const [height, setHeight] = useState(120)
  const [remoteImages, setRemoteImages] = useState(false)
  const [showQuoted, setShowQuoted] = useState(false)
  const [hasQuote, setHasQuote] = useState(false)
  const [blockedImages, setBlockedImages] = useState(false)

  const doc = useMemo(() => {
    const imgSrc = remoteImages ? 'data: cid: https: http:' : 'data: cid:'
    const csp = `default-src 'none'; img-src ${imgSrc}; style-src 'unsafe-inline'; font-src data:`
    const hideQuotes = showQuoted ? '' : `${QUOTE_SELECTORS.join(',')}{display:none!important}`
    return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<base target="_blank">
<style>
html,body{margin:0;padding:0;background:#fff;color:#111}
body{font:15px/1.55 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;overflow-wrap:anywhere;padding:4px 2px}
img{max-width:100%;height:auto}
table{max-width:100%!important}
a{color:#5a2fd4}
${hideQuotes}
</style></head><body>${replaceCidSources(html, inlineUrls)}</body></html>`
  }, [html, remoteImages, showQuoted, inlineUrls])

  useEffect(() => {
    const el = frame.current
    if (el === null) return
    let observer: ResizeObserver | undefined
    const onLoad = () => {
      const body = el.contentDocument?.body
      if (!body) return
      linkifyHtmlText(body)
      const measure = () => setHeight(Math.max(60, body.scrollHeight + 8))
      measure()
      observer?.disconnect()
      observer = new ResizeObserver(measure)
      observer.observe(body)
      setHasQuote(QUOTE_SELECTORS.some((s) => body.querySelector(s) !== null))
      setBlockedImages(
        Array.from(body.querySelectorAll('img')).some((img) => /^https?:/i.test(img.getAttribute('src') ?? '')),
      )
    }
    el.addEventListener('load', onLoad)
    return () => {
      el.removeEventListener('load', onLoad)
      observer?.disconnect()
    }
  }, [])

  return (
    <div className="mail-html">
      {blockedImages && !remoteImages ? (
        <p className="mail-html-notice muted small">
          {t('Bilder von fremden Servern sind blockiert — sie verraten dem Absender, dass die Mail geöffnet wurde.')}{' '}
          <button type="button" className="link-btn" onClick={() => setRemoteImages(true)}>
            {t('Bilder anzeigen')}
          </button>
        </p>
      ) : null}
      <iframe
        ref={frame}
        className="mail-html-frame"
        title={tFormat('Inhalt der Mail „{0}"', title || t('(Ohne Betreff)'))}
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        srcDoc={doc}
        style={{ height }}
      />
      {hasQuote ? (
        <button
          type="button"
          className="mail-quote-toggle"
          aria-expanded={showQuoted}
          onClick={() => setShowQuoted((v) => !v)}
        >
          <span className="mail-quote-dots" aria-hidden>
            ···
          </span>
          {showQuoted ? t('Verlauf ausblenden') : t('Verlauf anzeigen')}
        </button>
      ) : null}
    </div>
  )
}
