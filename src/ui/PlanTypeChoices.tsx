import { useEffect, useRef } from 'react'
import { t, tn } from '@/i18n'
import type { DetectedRoom, DetectionPreset } from '@/model/floorPlanDetection'
import { PRESET_LABEL } from './floorPlanLabels'

export interface TypeChoice {
  preset: DetectionPreset
  rooms: DetectedRoom[]
  wallMask: string
}

/** Results of the automatic plan type, best first. Picking one takes over exactly what is shown. */
export function PlanTypeChoices({ choices, image, aspect, shown, onShow, onChoose, onClose }: {
  choices: TypeChoice[]
  image: string
  aspect: number
  /** The result that the large surface shows */
  shown: number
  onShow: (index: number) => void
  onChoose: (index: number) => void
  onClose: () => void
}) {
  const section = useRef<HTMLElement>(null)
  // They replace longer settings that were scrolled down: start with the question and the most likely result
  useEffect(() => {
    // In braces: newer browsers return a promise here, which React would take for the cleanup
    section.current?.scrollIntoView({ block: 'start' })
  }, [])
  return (
    <section ref={section} data-type-choices={choices.length} className="grid scroll-mt-2 grid-cols-1 gap-2 rounded-lg border border-brand p-2 text-xs" aria-label={t('Which result looks right?')}>
      <p className="text-sm font-semibold">{t('Which result looks right?')}</p>
      <p className="text-ink-3">{t('Look for missing walls and rooms that run together. You can correct the result afterwards.')}</p>
      {/* Only a pointer that moves shows another result: they appear under one that rests where Detect was */}
      {choices.map((choice, index) => (
        <button key={choice.preset} type="button" data-type-choice={choice.preset} data-shown={shown === index} onPointerMove={event => { if (event.movementX || event.movementY) onShow(index) }} onFocus={() => onShow(index)} onClick={() => onChoose(index)}
          className={`grid min-w-0 grid-cols-1 gap-1.5 rounded-lg border p-1.5 text-left ${shown === index ? 'border-brand bg-brand-50' : 'border-line'}`}>
          <span className="relative block w-full overflow-hidden rounded bg-white" style={{ aspectRatio: aspect }}>
            <img src={image} alt="" draggable={false} className="absolute inset-0 h-full w-full opacity-60" />
            <img src={choice.wallMask} alt="" draggable={false} className="absolute inset-0 h-full w-full" />
            <svg aria-hidden="true" viewBox="0 0 1000 1000" preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
              {choice.rooms.map(room => <path key={room.id} d={room.regionPath} fill={`hsl(${(room.id * 67) % 360} 70% 55%)`} fillOpacity={0.4} shapeRendering="crispEdges" />)}
            </svg>
          </span>
          <span className="flex min-w-0 items-center justify-between gap-2">
            <span className="min-w-0 truncate font-semibold">{t(PRESET_LABEL[choice.preset])}</span>
            <span className="shrink-0 text-ink-3">{tn(choice.rooms.length, '{count} room', '{count} rooms')}</span>
          </span>
          {index === 0 && <span className="text-brand">{t('Most likely')}</span>}
        </button>
      ))}
      <button type="button" data-type-none onClick={onClose} className="min-h-9 rounded-lg border border-line px-2">{t('None of these: choose the type myself')}</button>
    </section>
  )
}
