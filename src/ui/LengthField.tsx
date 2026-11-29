import { useId, useState } from 'react'
import { msg, t } from '@/i18n'
import { formatLength, parseLength, useUnits, useUnitSettings, type UnitChoice } from '@/model/units'

interface Props {
  /** Metres; null shows an empty field */
  value: number | null
  label: string
  /** Label for screen readers only */
  hideLabel?: boolean
  id?: string
  min?: number
  max?: number
  signed?: boolean
  onCommit?: (metres: number) => void
  /**
   * Reports every readable value while typing (null while it cannot be read) instead of only on Enter or when the field
   * loses focus. Only for values that nothing expensive depends on.
   */
  onLive?: (metres: number | null) => void
}

/** A length typed in any unit ("12' 6"", "3.81 m", "381 cm"); see model/units.ts > parseLength */
export function LengthField({ value, label, hideLabel = false, id, min = 0, max = Infinity, signed = false, onCommit, onLive }: Props) {
  const units = useUnits()
  const ownId = useId()
  const fieldId = id ?? ownId
  /** Text being typed, and the value to go back to on Esc; null shows the value itself */
  const [draft, setDraft] = useState<{ text: string; from: number | null } | null>(null)
  const [left, setLeft] = useState(false)
  const read = (text: string) => parseLength(text, units, signed)
  const fits = (m: number | null): m is number => m !== null && m >= (signed ? -max : min) && m <= max
  const typed = draft ? read(draft.text) : value
  const invalid = draft !== null && left && draft.text.trim() !== '' && !fits(typed)

  const commit = () => {
    if (!draft) return
    if (!draft.text.trim()) return setDraft(null)
    const metres = read(draft.text)
    if (!fits(metres)) return setLeft(true)
    onCommit?.(metres)
    setDraft(null)
  }

  return (
    <div className="grid min-w-0 gap-1">
      <label htmlFor={fieldId} className={hideLabel ? 'sr-only' : 'text-[12px] font-semibold text-ink-2'}>{label}</label>
      <input
        id={fieldId}
        type="text"
        autoComplete="off"
        maxLength={40}
        value={draft?.text ?? (value === null ? '' : formatLength(value, units, 3))}
        placeholder={formatLength(3.81, units)}
        aria-invalid={invalid}
        aria-describedby={`${fieldId}-hint`}
        className={`w-full min-w-0 rounded-lg border bg-surface px-3 py-2 text-sm ${invalid ? 'border-red-500' : 'border-line'}`}
        onChange={event => {
          const text = event.target.value
          setDraft(previous => ({ text, from: previous ? previous.from : value }))
          setLeft(false)
          const metres = read(text)
          onLive?.(fits(metres) ? metres : null)
        }}
        onBlur={commit}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            // Leaving the field commits it, and hands Ctrl/Cmd+Z back to the plan; a refused length stays to be corrected
            const metres = draft && read(draft.text)
            if (onCommit && (!draft || fits(metres))) event.currentTarget.blur()
            else commit()
          }
          else if (event.key === 'Escape' && draft) {
            onLive?.(draft.from)
            setDraft(null)
          }
        }}
      />
      <span id={`${fieldId}-hint`} className={`text-[11px] ${invalid ? 'text-red-500' : 'text-ink-3'}`}>
        {invalid
          ? typed === null || !Number.isFinite(max)
            ? t('Enter a length such as {example}.', { example: formatLength(3.81, units) })
            : t('Enter a length between {min} and {max}.', { min: formatLength(signed ? -max : min, units), max: formatLength(max, units) })
          // How the text was read, in the other unit: a wrong unit is easy to spot
          : typed !== null && (draft || units === 'imperial') ? `= ${formatLength(typed, units === 'imperial' ? 'metric' : 'imperial')}` : ''}
      </span>
    </div>
  )
}

const CHOICE_LABEL: Record<UnitChoice, string> = {
  auto: msg('Automatic'),
  metric: msg('Meters'),
  imperial: msg('Feet'),
}

export function UnitPicker() {
  const choice = useUnitSettings(s => s.choice)
  const setChoice = useUnitSettings(s => s.setChoice)
  return (
    <div role="group" aria-label={t('Units')} className="flex gap-1 rounded-lg border border-line bg-surface p-1">
      {(Object.keys(CHOICE_LABEL) as UnitChoice[]).map(value => (
        <button key={value} type="button" data-unit-choice={value} aria-pressed={choice === value} title={t(CHOICE_LABEL[value])} onClick={() => setChoice(value)}
          className={`min-h-9 min-w-0 flex-1 truncate rounded px-2 text-xs ${choice === value ? 'bg-brand text-white' : 'text-ink-2'}`}>
          {t(CHOICE_LABEL[value])}
        </button>
      ))}
    </div>
  )
}
