import { tFormat, t } from './i18n'
import { LanguageSettings } from './LanguageSettings'
import { translateText } from './languageSession'


import { useState } from 'react'
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from '@ui-sdk/react/dialog'
import { ThemeAppearanceControl } from './ThemeProvider'

/**
 * Alles, was zum angemeldeten Konto gehört, hinter einem Knopf.
 *
 * Vorher standen Adresse, Datenbankpfad, Erscheinungsbild und „Abmelden“
 * nebeneinander in der Kopfzeile. Auf dem Handy war das eine Zeile aus
 * gequetschten Knöpfen mit 0,68rem Schrift — unlesbar und ständig im Weg.
 *
 * Hier ist Platz: die drei Erscheinungsbild-Knöpfe passen in voller Größe,
 * und die Verwaltung ist aus jeder Ansicht erreichbar statt nur aus dem
 * Posteingang. Auf dem Handy fährt das Menü als Blatt von unten herein, wo
 * der Daumen ist; auf dem Rechner erscheint es als Fenster.
 *
 * Der Dialog liegt in der obersten Ebene des Browsers. Ein Overlay mit
 * position: fixed blieb in der Glas-Kopfzeile hängen — backdrop-filter macht
 * sie zum Bezugsrahmen, und das Menü wurde auf ihre Höhe zugeschnitten.
 */

type Props = {
  email: string
  /** Nur zur Fehlersuche interessant, deshalb ganz unten und kleingedruckt. */
  databasePath: string
  isAdmin: boolean
  /** Büro eines Betriebs mit gebuchtem Post. Alte Konten bleiben berechtigt. */
  canManageMailboxes?: boolean
  onOpenMailboxes: () => void
  onOpenSignatures: () => void
  onOpenNotifications: () => void
  onOpenUsers: () => void
  onLogout: () => void
}

/** Der erste Buchstabe der Adresse als Erkennungszeichen. */
function initial(email: string): string {
  const letter = email.trim().charAt(0)
  return letter === '' ? '?' : letter.toUpperCase()
}

export default function AccountMenu({
  email,
  databasePath,
  isAdmin,
  canManageMailboxes = true,
  onOpenMailboxes,
  onOpenSignatures,
  onOpenNotifications,
  onOpenUsers,
  onLogout,
}: Props) {
  const [open, setOpen] = useState(false)

  function choose(action: () => void) {
    setOpen(false)
    action()
  }

  return (
    <Dialog open={open} onOpenChange={(next) => setOpen(next)} presentation="auto">
      <DialogTrigger
        className="account-btn"
        aria-label={tFormat("Konto {0}", email)}
        title={email}
      >
        <span aria-hidden>{translateText(initial(email))}</span>
      </DialogTrigger>
      <DialogBackdrop className="account-backdrop" />
      <DialogContent className="account-sheet card">
        <div className="account-head">
          <span className="account-avatar" aria-hidden>
            {translateText(initial(email))}
          </span>
          <span className="account-identity">
            <DialogTitle render={<strong />}>{t("Angemeldet")}</DialogTitle>
            <span className="muted small account-email">{translateText(email)}</span>
          </span>
          <DialogClose className="icon-btn account-close" aria-label={t("Schließen")}>
            ✕
          </DialogClose>
        </div>

        <div className="account-section">
          <span className="account-section-label">{t("Erscheinungsbild")}</span>
          <LanguageSettings /><ThemeAppearanceControl />
        </div>

        <div className="account-section account-actions">
          {canManageMailboxes ? (
            <button type="button" onClick={() => choose(onOpenMailboxes)}>{t("Postfächer verwalten")}</button>
          ) : null}
          <button type="button" onClick={() => choose(onOpenSignatures)}>{t("Signaturen")}</button>
          <button type="button" onClick={() => choose(onOpenNotifications)}>{t("Benachrichtigungen")}</button>
          {isAdmin ? (
            <button type="button" onClick={() => choose(onOpenUsers)}>{t("Benutzer verwalten")}</button>
          ) : null}
          <button type="button" className="account-logout" onClick={() => choose(onLogout)}>{t("Abmelden")}</button>
        </div>

        <p className="account-path muted">{t("Daten unter ")}<code>{translateText(databasePath)}</code>
        </p>
      </DialogContent>
    </Dialog>
  )
}
