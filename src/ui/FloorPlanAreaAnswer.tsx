import { useEffect, useRef, useState } from 'react'
import { CircleHelp, X } from 'lucide-react'
import { msg, t, tn } from '@/i18n'
import type { BoundaryTool, RoomProblem } from '@/model/floorPlanDetection'
import type { AreaAnswer, PlanGap } from '@/model/floorPlanGaps'
import { formatArea, formatThickness, formatLength, useUnits } from '@/model/units'

/** A room is never asked about: it is selected instead */
export type ShownAnswer = Exclude<AreaAnswer, { kind: 'room' }>

type Closing = Extract<BoundaryTool, 'wall' | 'door' | 'opening' | 'window'>

const CLOSE_LABEL: Record<Closing, string> = {
  wall: msg('Wall'),
  door: msg('Door'),
  opening: msg('Wall opening'),
  window: msg('Window'),
}
/** Narrower gaps can only be wall (m): nothing else is placed there */
const MIN_OPENING = 0.5

const PROBLEM: Record<RoomProblem, string> = {
  small: msg('This area is closed, but at {area} it is too small to be a room. If it belongs to the room next to it, erase what separates them.'),
  narrow: msg('This area ({area}) is closed, but too narrow to be a room. If it belongs to the room next to it, erase what separates them.'),
  irregular: msg('This area ({area}) is closed, but too irregular to be a room. Erase walls that are not real, or add missing ones.'),
}

interface Props {
  /** Where it is shown: next to the plan, or in the side panel on narrow screens */
  place: 'plan' | 'panel'
  answer: ShownAnswer
  busy: boolean
  minRoomArea: number
  onShowGap: (gap: PlanGap) => void
  onCloseGap: (gap: PlanGap, tool: Closing) => void
  onRestore: (index: number) => void
  onClose: () => void
}

/** Why the clicked area is no room, and what would make it one */
export function FloorPlanAreaAnswer({ place, answer, busy, minRoomArea, onShowGap, onCloseGap, onRestore, onClose }: Props) {
  const units = useUnits()
  const [chosen, setChosen] = useState(0)
  const card = useRef<HTMLElement>(null)
  useEffect(() => {
    // The side panel may be scrolled elsewhere
    if (place === 'panel') { card.current?.scrollIntoView({ block: 'start' }) }
  }, [place, answer])

  const gaps = answer.kind === 'open' ? answer.gaps : []
  // A new answer has its own gaps
  const index = Math.min(chosen, gaps.length - 1)
  const gap = gaps[index]
  const size = (value: number) => (value < 1 ? formatThickness(value, units) : formatLength(value, units))
  const button = 'min-h-10 min-w-0 rounded-lg border border-line px-2 font-semibold disabled:opacity-40'

  return (
    <section ref={card} data-area-answer={answer.kind} data-area-place={place} role="status" aria-label={t('Why is this not a room?')} className="grid scroll-mt-4 grid-cols-1 gap-2 text-xs">
      <div className="flex items-center gap-2">
        <CircleHelp aria-hidden="true" size={16} className="shrink-0 text-warn" />
        <strong className="min-w-0 flex-1">{t('Why is this not a room?')}</strong>
        <button type="button" data-area-close title={t('Close')} aria-label={t('Close')} onClick={onClose} className="grid size-9 shrink-0 place-items-center rounded-lg text-ink-3 hover:bg-surface-2"><X size={15} /></button>
      </div>
      {answer.kind === 'open' && <p>{tn(gaps.length, 'This area ({area}) is open at {count} marked gap, so it counts as outside. Close it to make it a room.', 'This area ({area}) is open at {count} marked gaps, so it counts as outside. Close them all to make it a room.', { area: formatArea(answer.area, units) })}</p>}
      {answer.kind === 'closed' && <p>{t(PROBLEM[answer.problem], { area: formatArea(answer.area, units) })}{answer.problem === 'small' && ` ${t('A room needs at least {area}.', { area: formatArea(minRoomArea, units) })}`}</p>}
      {answer.kind === 'excluded' && <>
        <p>{t('You left this room out. It stays left out when you detect rooms again.')}</p>
        <button type="button" data-area-restore disabled={busy} onClick={() => onRestore(answer.index)} className={button}>{t('Bring this room back')}</button>
      </>}
      {answer.kind === 'wall' && <p>{t('This place is marked as a wall or an opening. If it is neither, such as furniture, remove it with Erase.')}</p>}
      {answer.kind === 'outdated' && <p>{t('This area is closed and should be a room. Detect rooms again.')}</p>}
      {answer.kind === 'outside' && <p>{t('This area is outside, or too much of its outline is open to mark single gaps. Add the missing walls, or trace a patio or garden with Outdoor boundary. If many walls are missing, try another floor plan type.')}</p>}

      {gap && <>
        <div className="grid grid-cols-1 gap-1">
          {gaps.map((entry, i) => (
            <button key={i} type="button" data-area-gap={i + 1} aria-pressed={i === index} onClick={() => { setChosen(i); onShowGap(entry) }}
              className={`flex min-h-10 min-w-0 items-center gap-2 rounded-lg border px-2 text-left ${i === index ? 'border-brand bg-brand-50' : 'border-line'}`}>
              <span aria-hidden="true" className="grid size-5 shrink-0 place-items-center rounded-full bg-pink-600 text-[11px] font-bold text-white">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate">{t('Gap {n}: {width} wide', { n: i + 1, width: size(entry.widthM) })}</span>
              <span className="shrink-0 text-ink-3">{t('Show on plan')}</span>
            </button>
          ))}
        </div>
        <p className="font-semibold">{gaps.length > 1 ? t('Close gap {n} with:', { n: index + 1 }) : t('Close the gap with:')}</p>
        <div className="grid grid-cols-2 gap-1.5">
          {(Object.keys(CLOSE_LABEL) as Closing[]).filter(tool => tool === 'wall' || gap.widthM >= MIN_OPENING).map(tool => (
            <button key={tool} type="button" data-area-fix={tool} disabled={busy} title={t(CLOSE_LABEL[tool])} onClick={() => onCloseGap(gap, tool)} className={button}><span className="block truncate">{t(CLOSE_LABEL[tool])}</span></button>
          ))}
        </div>
        <p className="text-ink-3">{t('You can also paint over the gap yourself. Undo takes it back.')}</p>
      </>}
    </section>
  )
}
