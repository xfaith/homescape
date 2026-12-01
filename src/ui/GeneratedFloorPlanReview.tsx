import { AlertTriangle, Check, CheckCircle2, Plus, RotateCw, X } from 'lucide-react'
import { t } from '@/i18n'
import { CATALOG, HINGED_DOOR, isSlidingDoor, isWallOpening, SLIDING_DOOR, STANDARD_DOOR_WALL_MIN, WALL_OPENING } from '@/model/catalog'
import type { FloorPlanImport } from '@/model/floorPlanImport'
import type { GeneratedDoorPatch, FloorPlanValidationIssue } from '@/model/floorPlanReview'
import { isAdded } from '@/model/floorPlanSuggestions'
import type { Item } from '@/model/types'
import { formatLength, useUnits, type Units } from '@/model/units'

function issueMessage(issue: FloorPlanValidationIssue, units: Units) {
  switch (issue.code) {
    case 'no-rooms': return t('No rooms are ready to generate.')
    case 'room-overlap': return t('{count} overlapping room pairs must be corrected.', { count: issue.count })
    case 'invalid-door-placement': return t('{count} generated doors no longer pass native placement checks.', { count: issue.count })
    case 'short-shared-wall': return t('{count} shared wall segments are shorter than {length}. A standard indoor door will not fit; use a narrow door or wall opening.', { count: issue.count, length: formatLength(STANDARD_DOOR_WALL_MIN, units) })
    case 'unmatched-virtual-boundary': return t('A virtual boundary was not matched to a complete shared wall.')
    case 'invalid-shape': return t('{count} opening candidates have an unsupported shape or size.', { count: issue.count })
    case 'strict-filter': return t('{count} ambiguous opening candidates were removed by strict validation.', { count: issue.count })
    case 'no-wall': return t('{count} opening candidates could not be matched to a generated wall.', { count: issue.count })
    case 'overlap': return t('{count} opening candidates overlap an accepted opening.', { count: issue.count })
    case 'blocked': return t('{count} opening candidates failed clearance or door-swing checks.', { count: issue.count })
  }
}

export function FloorPlanReadiness({ issues }: { issues: FloorPlanValidationIssue[] }) {
  const units = useUnits()
  const errors = issues.filter(issue => issue.severity === 'error')
  const warnings = issues.filter(issue => issue.severity === 'warning')
  return <section data-floor-plan-readiness className={`grid gap-2 rounded-lg border p-2 ${errors.length ? 'border-red-400/60' : warnings.length ? 'border-orange-400/50' : 'border-green-500/50'}`}>
    <div className="flex items-center gap-2 font-semibold">
      {errors.length ? <AlertTriangle size={16} className="text-red-400" /> : <CheckCircle2 size={16} className="text-green-500" />}
      {errors.length ? t('Not ready to generate') : t('Ready to generate')}
    </div>
    {!issues.length && <p className="opacity-75">{t('No structural generation problems were found.')}</p>}
    {issues.map(issue => <p key={issue.code} className={issue.severity === 'error' ? 'text-red-400' : 'text-orange-400'}>{issue.severity === 'error' ? t('Error') : t('Warning')}: {issueMessage(issue, units)}</p>)}
  </section>
}

/** Things found on the plan. They are dashed in the preview until they are added. */
export function PlanSuggestions({ preview, onToggle, onTurn }: { preview: FloorPlanImport; onToggle: (id: string) => void; onTurn: (id: string) => void }) {
  if (!preview.suggestions?.length) return null
  return <section data-plan-suggestions={preview.suggestions.length} className="grid grid-cols-1 gap-2 rounded-lg border border-line p-2">
    <p className="font-semibold">{t('Suggestions')}</p>
    <p className="text-ink-3">{t('Found on the plan. They are only added when you choose them. The arrow points up the stairs.')}</p>
    {preview.suggestions.map(({ item, fits }) => {
      const added = isAdded(preview, item.id)
      return <div key={item.id} data-suggestion={item.kind} data-suggestion-added={added} className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1">{CATALOG[item.kind].label}{!fits && <span className="block text-warn">{t('There is not enough room for the stairs here.')}</span>}</span>
        {fits && <>
          <button type="button" data-suggestion-turn title={t('Turn around')} aria-label={t('Turn around')} onClick={() => onTurn(item.id)} className="grid size-10 shrink-0 place-items-center rounded-lg border border-line"><RotateCw size={15} /></button>
          <button type="button" data-suggestion-toggle aria-pressed={added} onClick={() => onToggle(item.id)}
            className={`flex min-h-10 shrink-0 items-center gap-1 rounded-lg border px-3 font-semibold ${added ? 'border-brand bg-brand-50 text-brand' : 'border-line'}`}>
            {added ? <Check size={15} /> : <Plus size={15} />}{added ? t('Added to the floor') : t('Add to the floor')}
          </button>
        </>}
      </div>
    })}
  </section>
}

export function GeneratedDoorEditor({ door, onChange, onClose }: { door: Item; onChange: (patch: GeneratedDoorPatch) => void; onClose: () => void }) {
  const units = useUnits()
  const opening = isWallOpening(door)
  const sliding = isSlidingDoor(door)
  const range = opening ? WALL_OPENING : sliding ? SLIDING_DOOR : HINGED_DOOR
  const width = door.len ?? range.def
  const button = (active: boolean) => `rounded border px-2 py-1 ${active ? 'border-brand bg-brand-50 text-brand' : 'border-line bg-surface'}`
  const within = (r: { min: number; max: number }) => Math.max(r.min, Math.min(r.max, width))
  const setType = (type: 'hinged' | 'sliding' | 'opening') => {
    if (type === 'opening') onChange({ variant: 'opening', len: within(WALL_OPENING), len2: undefined, hinge: undefined, swing: undefined })
    else if (type === 'sliding') onChange({ variant: 'sliding', len: within(SLIDING_DOOR), len2: undefined, hinge: door.hinge ?? 'left', swing: undefined })
    else onChange({ variant: undefined, len: within(HINGED_DOOR), len2: undefined, hinge: door.hinge ?? 'left', swing: door.swing ?? 'in' })
  }
  return <section data-generated-door-editor className="grid gap-2 rounded-lg border border-brand/50 bg-brand-50/40 p-2">
    <div className="flex items-center gap-2">
      <strong>{t('Generated door')}</strong>
      <button type="button" title={t('Close')} onClick={onClose} className="ml-auto rounded p-1"><X size={14} /></button>
    </div>
    <p className="opacity-70">{t('Changes here affect the generated plan only. The corrected detection remains unchanged.')}</p>
    <div className="flex items-center gap-2">
      <span className="w-14 opacity-70">{t('Type')}</span>
      <button type="button" className={button(!opening && !sliding)} aria-pressed={!opening && !sliding} onClick={() => setType('hinged')}>{t('Hinged')}</button>
      <button type="button" className={button(sliding)} aria-pressed={sliding} onClick={() => setType('sliding')}>{t('Sliding glass')}</button>
      <button type="button" className={button(opening)} aria-pressed={opening} onClick={() => setType('opening')}>{t('Wall opening')}</button>
    </div>
    <label className="grid gap-1">
      <span>{t('Width')}: {formatLength(width, units)}</span>
      <input data-generated-door-width type="range" min={range.min} max={range.max} step={0.05} value={width} onChange={event => onChange({ len: Number(event.target.value) })} />
    </label>
    {!opening && <>
      <div className="flex items-center gap-2">
        <span className="w-14 opacity-70">{sliding ? t('Side') : t('Hinge')}</span>
        <button type="button" className={button((door.hinge ?? 'left') === 'left')} aria-pressed={(door.hinge ?? 'left') === 'left'} onClick={() => onChange({ hinge: 'left' })}>{t('Left')}</button>
        <button type="button" className={button(door.hinge === 'right')} aria-pressed={door.hinge === 'right'} onClick={() => onChange({ hinge: 'right' })}>{t('Right')}</button>
      </div>
      {!sliding && <div className="flex items-center gap-2">
        <span className="w-14 opacity-70">{t('Opens')}</span>
        <button type="button" className={button((door.swing ?? 'in') === 'in')} aria-pressed={(door.swing ?? 'in') === 'in'} onClick={() => onChange({ swing: 'in' })}>{t('Inward')}</button>
        <button type="button" className={button(door.swing === 'out')} aria-pressed={door.swing === 'out'} onClick={() => onChange({ swing: 'out' })}>{t('Outward')}</button>
      </div>}
    </>}
  </section>
}
