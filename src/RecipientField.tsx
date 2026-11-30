import { useState } from 'react'
import {
  Combobox,
  ComboboxChip,
  ComboboxChipRemove,
  ComboboxChips,
  ComboboxContent,
  ComboboxCreate,
  ComboboxGroup,
  ComboboxGroupLabel,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxValue,
} from '@ui-sdk/react/combobox'
import { t, tFormat } from './i18n'
import { isAddress, matchContacts, recentRecipients, splitAddresses, type Contact } from './contacts'

function initials(c: Contact): string {
  const source = c.name ?? c.address
  const words = source.split(/[\s@._-]+/).filter(Boolean)
  return ((words[0]?.[0] ?? '') + (words[1]?.[0] ?? '')).toUpperCase() || '?'
}

function ContactOption({ contact }: { contact: Contact }) {
  return (
    <ComboboxItem
      value={contact.address}
      label={contact.name ?? contact.address}
      className="recipient-option"
    >
      <span className="recipient-avatar" aria-hidden>{initials(contact)}</span>
      <span className="recipient-option-text">
        <span className="recipient-option-name">{contact.name ?? contact.address}</span>
        {contact.name ? <span className="recipient-option-address">{contact.address}</span> : null}
      </span>
    </ComboboxItem>
  )
}

/**
 * „An" als Chips: Adressen tippen oder einfügen (Komma, Semikolon und
 * Leerzeichen trennen), oder aus den Vorschlägen wählen. Ohne Eingabe stehen
 * dort, wer in der offenen Mail vorkommt und wen man zuletzt angeschrieben hat.
 */
export function RecipientField({
  value,
  onChange,
  query,
  onQueryChange,
  contacts,
  fromThisMail,
  autoFocus,
}: {
  value: string[]
  onChange: (next: string[]) => void
  /** Was im Feld steht und noch keine Adresse geworden ist — geht beim Senden mit. */
  query: string
  onQueryChange: (query: string) => void
  contacts: Contact[]
  fromThisMail: Contact[]
  autoFocus?: boolean
}) {
  const [open, setOpen] = useState(false)
  const chosen = new Set(value)
  const byAddress = new Map([...fromThisMail, ...contacts].map((c) => [c.address, c]))
  const labelOf = (address: string) => byAddress.get(address)?.name ?? address

  const typed = query.trim()
  const fromMail = fromThisMail.filter((c) => !chosen.has(c.address))
  const recent = recentRecipients(contacts, 12)
    .filter((c) => !chosen.has(c.address) && !fromMail.some((m) => m.address === c.address))
    .slice(0, 6)
  const matches = typed === '' ? [] : matchContacts(contacts, typed, 8).filter((c) => !chosen.has(c.address))
  const canCreate = isAddress(typed) && !chosen.has(typed.toLowerCase()) && !matches.some((c) => c.address === typed.toLowerCase())
  const hasSuggestions = typed === '' ? fromMail.length + recent.length > 0 : matches.length > 0 || canCreate

  function add(addresses: string[]) {
    onChange([...new Set([...value, ...addresses.map((a) => a.toLowerCase())])])
  }

  // Trennzeichen machen aus dem Getippten Chips; ein Rest bleibt stehen.
  function changeQuery(next: string, details: { reason: string }) {
    // Beim Schließen leert die Liste das Feld. Getipptes soll aber nicht
    // verschwinden, nur weil man woanders hintippt: eine fertige Adresse wird
    // zum Chip, alles andere bleibt stehen und geht beim Senden mit.
    if (next === '' && details.reason !== 'input-change' && details.reason !== 'item-press') {
      if (isAddress(typed)) {
        add([typed])
        onQueryChange('')
      }
      return
    }
    if (/[,;\s]/.test(next)) {
      const found = splitAddresses(next)
      if (found.length > 0) {
        add(found)
        const rest = next.split(/[,;\s]+/).pop() ?? ''
        onQueryChange(isAddress(rest) ? '' : rest)
        return
      }
    }
    onQueryChange(next)
  }

  return (
    <Combobox
      multiple
      filter={false}
      value={value}
      onValueChange={(next) => onChange((next as string[]) ?? [])}
      query={query}
      onQueryChange={changeQuery}
      open={open}
      onOpenChange={setOpen}
      itemToLabel={labelOf}
      autoHighlight
      modal={false}
      announcement={(change) =>
        change.type === 'results'
          ? change.count === 0
            ? null
            : tFormat(change.count === 1 ? '{0} Vorschlag' : '{0} Vorschläge', change.count)
          : change.type === 'removed'
            ? tFormat('{0} entfernt', change.label)
            : null
      }
    >
      <ComboboxChips className="recipient-chips">
        <ComboboxValue>
          {(state) =>
            (state.value as string[]).map((address, index) => (
              <ComboboxChip key={address} value={address} className="recipient-chip" title={address}>
                {state.labels[index]}
                <ComboboxChipRemove
                  className="recipient-chip-remove"
                  aria-label={tFormat('{0} entfernen', state.labels[index])}
                >
                  ×
                </ComboboxChipRemove>
              </ComboboxChip>
            ))
          }
        </ComboboxValue>
        <ComboboxInput
          id="send-mail-to"
          data-testid="send-mail-to"
          className="recipient-input"
          aria-label={t('Empfänger')}
          placeholder={value.length === 0 ? t('Name oder Adresse') : ''}
          autoComplete="off"
          inputMode="email"
          autoFocus={autoFocus}
          onFocus={() => setOpen(true)}
        />
      </ComboboxChips>
      {/* Ohne Vorschlag bleibt die Liste offen, aber unsichtbar — geschlossen
          würde sie das Getippte leeren. */}
      <ComboboxContent
        className="recipient-popup"
        data-empty={hasSuggestions ? undefined : ''}
        sideOffset={6}
        align="start"
      >
        <ComboboxList>
          {typed === '' ? (
            <>
              {fromMail.length > 0 ? (
                <ComboboxGroup>
                  <ComboboxGroupLabel className="recipient-group">{t('Aus dieser Mail')}</ComboboxGroupLabel>
                  {fromMail.map((c) => (
                    <ContactOption key={c.address} contact={c} />
                  ))}
                </ComboboxGroup>
              ) : null}
              {recent.length > 0 ? (
                <ComboboxGroup>
                  <ComboboxGroupLabel className="recipient-group">{t('Zuletzt angeschrieben')}</ComboboxGroupLabel>
                  {recent.map((c) => (
                    <ContactOption key={c.address} contact={c} />
                  ))}
                </ComboboxGroup>
              ) : null}
            </>
          ) : (
            matches.map((c) => <ContactOption key={c.address} contact={c} />)
          )}
          {canCreate ? (
            <ComboboxCreate className="recipient-option recipient-create" onCreate={(q) => add([q.trim()])}>
              <span className="recipient-avatar" aria-hidden>+</span>
              <span className="recipient-option-text">
                <span className="recipient-option-name">{typed}</span>
                <span className="recipient-option-address">{t('Als Empfänger hinzufügen')}</span>
              </span>
            </ComboboxCreate>
          ) : null}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  )
}
