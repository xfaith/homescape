import type { ReactNode } from 'react'
import { CheckCircle2, ChevronRight, Maximize2 } from 'lucide-react'
import { t, tn } from '@/i18n'
import { HINGED_DOOR } from '@/model/catalog'
import type { AreaLink } from '@/model/floorPlanAreas'
import { spaceOf } from '@/model/floorPlanDetection'
import type { FloorPlanEditorSession } from '@/model/floorPlanEditor'
import { outdatedReasons, type ReviewTask } from '@/model/floorPlanGuide'
import type { FloorPlanImport, OpeningDiagnosticReason } from '@/model/floorPlanImport'
import type { FloorPlanValidationIssue, GeneratedDoorPatch } from '@/model/floorPlanReview'
import { WALL_H } from '@/model/geometry'
import type { ReferencePlan } from '@/model/referencePlan'
import type { Item } from '@/model/types'
import { formatArea, formatLength, formatThickness, useUnits } from '@/model/units'
import { FloorCheck } from './FloorPlanGuide'
import { OPENING_KIND_LABEL, OPENING_REASON, roomLabel, SPACE_LABEL } from './floorPlanLabels'
import { openStep, useFloorEmpty } from './useFloorPlanGuide'
import { FloorPlanReadiness, GeneratedDoorEditor, PlanSuggestions } from './GeneratedFloorPlanReview'
import { GeneratedGeometrySvg } from './GeneratedFloorPlanPreview'

interface Props {
  planKey: string
  plan: ReferencePlan
  session: FloorPlanEditorSession
  tasks: ReviewTask[]
  /** Home Assistant areas by room, and their names */
  links: ReadonlyMap<number, AreaLink>
  areaNames: ReadonlyMap<string, string>
  /** Actions of the selected room */
  actions: ReactNode
  preview: FloorPlanImport | null
  issues: FloorPlanValidationIssue[]
  busy: boolean
  error: string
  selectedDoor: Item | null
  selectedItemId: string | null
  onChange: (patch: Partial<FloorPlanEditorSession>) => void
  onTask: (task: ReviewTask) => void
  onSelectRoom: (id: number) => void
  onRestoreExcluded: () => void
  onPreview: () => void
  onExpandPreview: () => void
  onCancelPreview: () => void
  onSelectItem: (id: string | null) => void
  onEditDoor: (patch: GeneratedDoorPatch) => void
  onToggleSuggestion: (id: string) => void
  onTurnSuggestion: (id: string) => void
  onGenerate: () => void
}

type Switch = 'cleanGeometry' | 'includeDoors' | 'adaptiveDoorWidths' | 'narrowOpenings' | 'includeWindows' | 'strictOpenings'

export function FloorPlanReviewStep(props: Props) {
  const { planKey, plan, session, tasks, links, areaNames, preview, issues, busy, error, selectedDoor } = props
  const units = useUnits()
  const empty = useFloorEmpty()
  const rooms = session.rooms ?? []
  const blocked = issues.some(issue => issue.severity === 'error')
  const doorless = (item: Item) => item.kind === 'door' && item.variant === 'opening'

  const taskText = (task: ReviewTask) => {
    if (task.code === 'skipped') return t('A small or irregular region was left out')
    if (task.code === 'opening') return `${t(OPENING_KIND_LABEL[task.entry.kind])} · ${formatLength(task.entry.widthM, units)} × ${formatThickness(task.entry.thicknessM, units)}`
    const room = rooms.find(entry => entry.id === task.room)
    const name = room ? roomLabel(room) : ''
    return task.code === 'unclear' ? t('Check {room}: its region changed a lot', { room: name }) : t('{room} has no name', { room: name })
  }
  const option = (key: Switch, label: string, hint?: string) => (
    <label key={key} className="flex items-start gap-2">
      <input type="checkbox" data-import-option={key} checked={session[key]} onChange={event => props.onChange({ [key]: event.target.checked })} />
      <span>{label}{hint && <span className="block text-ink-3">{hint}</span>}</span>
    </label>
  )

  return (
    <div data-step-panel="review" className="grid grid-cols-1 gap-3 text-xs">
      {outdatedReasons(plan, session).length > 0 && <div data-review-outdated className="grid gap-2 rounded-lg border border-warn/60 p-2">
        <p>{t('The image, scale or settings changed after the last detection.')}</p>
        <button type="button" onClick={() => openStep(planKey, 'detect')} className="min-h-9 rounded-lg border border-line px-2 font-semibold">{t('Go to Detect')}</button>
      </div>}

      <section data-review-tasks={tasks.length} className="grid grid-cols-1 gap-1 rounded-lg border border-line p-2" aria-label={t('Things to check')}>
        {tasks.length ? <p className="font-semibold">{tn(tasks.length, '{count} thing to check', '{count} things to check')}</p>
          : <p className="flex items-center gap-2 font-semibold"><CheckCircle2 size={15} className="text-ok" />{t('Nothing left to check')}</p>}
        {tasks.length > 0 && <div className="grid max-h-48 grid-cols-1 gap-1 overflow-y-auto">
          {tasks.map(task => <button key={task.id} type="button" data-review-task={task.code} onClick={() => props.onTask(task)} className="flex min-h-9 min-w-0 items-center gap-2 rounded-lg px-1.5 text-left hover:bg-surface-2">
            <span className={`size-2 shrink-0 rounded-full ${task.code === 'unnamed' ? 'bg-ink-3' : 'bg-warn'}`} />
            <span className="min-w-0 flex-1">{taskText(task)}{task.code === 'opening' && <span className="block text-ink-3">{t(OPENING_REASON[task.entry.reason as Exclude<OpeningDiagnosticReason, 'accepted'>])}</span>}</span>
            <ChevronRight size={14} className="shrink-0 text-ink-3" />
          </button>)}
        </div>}
      </section>

      <section className="grid grid-cols-1 gap-2 rounded-lg border border-line p-2">
        <p className="font-semibold">{t('Detected rooms')}: {rooms.length}</p>
        <div data-room-list className="grid max-h-56 grid-cols-1 gap-1 overflow-y-auto">
          {rooms.map(room => (
            <button key={room.id} type="button" data-room-row={room.id} aria-pressed={session.selectedRoom === room.id} onClick={() => props.onSelectRoom(room.id)}
              className={`grid min-w-0 gap-0.5 rounded-lg border px-2 py-1.5 text-left ${session.selectedRoom === room.id ? 'border-brand bg-brand-50' : 'border-transparent hover:bg-surface-2'}`}>
              <span className="flex min-w-0 justify-between gap-2 font-semibold"><span className="truncate">{roomLabel(room)}</span><span className="shrink-0">{formatArea(room.area, units)}</span></span>
              <span className="text-ink-3">{formatLength(room.widthM, units)} × {formatLength(room.depthM, units)}{spaceOf(room) !== 'indoor' ? ` · ${t(SPACE_LABEL[spaceOf(room)])}` : ''}</span>
              {links.has(room.id) && <span data-room-link={links.get(room.id)!.areaId} className="truncate text-ink-3">{t('Area: {name}', { name: areaNames.get(links.get(room.id)!.areaId) ?? '' })}</span>}
            </button>
          ))}
        </div>
        {props.actions ?? <p className="text-ink-3">{t('Select a room here or on the plan to name, change, merge or exclude it.')}</p>}
        <p data-area-hint className="text-ink-3">{t('Is a room missing? Click that place on the plan to see why.')}</p>
        {session.excluded.length > 0 && <button type="button" data-restore-excluded onClick={props.onRestoreExcluded} className="min-h-9 rounded-lg border border-line px-2">{tn(session.excluded.length, 'Bring back {count} excluded room', 'Bring back {count} excluded rooms')}</button>}
      </section>

      <section className="grid grid-cols-1 gap-2 rounded-lg border border-line p-2">
        {option('cleanGeometry', t('Clean up small wall notches and protrusions'), t('Simplifies shallow irregularities in the generated geometry. Does not change your detection overlay.'))}
        {option('includeDoors', t('Automatically place doors'))}
        {session.includeDoors && option('adaptiveDoorWidths', t('Try narrower hinged doors when standard doors do not fit'))}
        {session.includeDoors && option('narrowOpenings', t('Allow narrow doorless openings when doors do not fit'))}
        {option('includeWindows', t('Automatically place fixed exterior windows'))}
        {(session.includeDoors || session.includeWindows) && option('strictOpenings', t('Use stricter opening validation'), t('Rejects ambiguous shapes and openings that do not closely align with a generated wall. May omit genuine openings.'))}
        <p className="text-ink-3">{t('By default, generate clean rooms and walls only. Add doors and windows using the normal editor.')}</p>
      </section>

      <FloorCheck planKey={planKey} />
      <button type="button" disabled={busy || !empty || !rooms.length || !session.wallMask} onClick={props.onPreview} className={`min-h-10 rounded-lg px-3 text-sm font-semibold disabled:opacity-40 ${preview ? 'border border-line' : 'bg-brand text-white'}`}>
        {busy ? t('Preparing 3D plan…') : t('Preview 3D floor plan')}
      </button>
      {error && <p role="alert" className="text-miss">{error}</p>}
      {preview && <>
        <div className="relative">
          <GeneratedGeometrySvg plan={plan} preview={preview} selectedItemId={props.selectedItemId} onSelectItem={props.onSelectItem} className="w-full rounded bg-white" />
          <button data-expand-generated-preview type="button" title={t('Preview 3D floor plan')} aria-label={t('Preview 3D floor plan')} onClick={props.onExpandPreview} className="absolute right-2 top-2 rounded-lg bg-card/90 p-2 text-ink shadow"><Maximize2 size={16} /></button>
        </div>
        <p className="text-ink-3">{t('Select a generated door in the preview to adjust its type, width, hinge or opening direction.')}</p>
        {selectedDoor && <GeneratedDoorEditor door={selectedDoor} onChange={props.onEditDoor} onClose={() => props.onSelectItem(null)} />}
        <PlanSuggestions preview={preview} onToggle={props.onToggleSuggestion} onTurn={props.onTurnSuggestion} />
        <p>{tn(preview.rooms.length, '{count} room', '{count} rooms')} · {tn(preview.items.filter(item => item.kind === 'door' && !doorless(item)).length, '{count} door', '{count} doors')} · {tn(preview.items.filter(item => item.kind === 'window').length, '{count} window', '{count} windows')} · {tn(preview.items.filter(doorless).length, '{count} doorless opening', '{count} doorless openings')}</p>
        <p className="text-ink-3">{t('Uses native {height} walls. Review the generated geometry in the editor.', { height: formatLength(WALL_H, units) })}{session.includeDoors && ` ${t('Standard doors are {width} wide; narrower doors are optional. Adjust up to {max} in the editor.', { width: formatLength(HINGED_DOOR.def, units), max: formatLength(HINGED_DOOR.max, units) })}`}</p>
        {!!preview.virtualBoundaries && <p className="text-ink-2">{tn(preview.virtualBoundaries, '{count} virtual room boundary', '{count} virtual room boundaries')}</p>}
        {preview.unresolvedVirtualBoundary && <p className="text-warn">{t('Some virtual boundaries were not matched to a complete shared wall. Review the geometry before generation.')}</p>}
        <p className="text-ink-3">{t('Grouped regions retain their shared room name. Use Erase before generation if a physical partition should be removed.')}</p>
        <FloorPlanReadiness issues={issues} />
        <button type="button" disabled={blocked} onClick={props.onGenerate} className="min-h-10 rounded-lg bg-brand px-3 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40">{t('Generate 3D floor plan')}</button>
        <button type="button" onClick={props.onCancelPreview} className="min-h-9 rounded-lg border border-line px-2">{t('Cancel preview')}</button>
      </>}
    </div>
  )
}
