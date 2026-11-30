import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent } from 'react'
import { msg, t } from '@/i18n'
import { START_CORNERS, validCorners } from '@/model/floorPlanImage'
import type { Corners } from '@/model/floorPlanProjection'
import { useReferencePlan, type ReferencePlan } from '@/model/referencePlan'
import { PlanLoupe } from './PlanLoupe'
import { BOARD_WIDTH, normalizedPoint, type useFloorPlanViewport } from './useFloorPlanViewport'

const LABELS = [
  msg('Top left corner of the plan'),
  msg('Top right corner of the plan'),
  msg('Bottom right corner of the plan'),
  msg('Bottom left corner of the plan'),
]

const NUDGE: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }

interface Props {
  planKey: string
  plan: ReferencePlan
  image: string
  view: ReturnType<typeof useFloorPlanViewport>
}

/** Four corners to place on a photo taken at an angle; drawn inside the viewport of the image editor */
export function PhotoCorners({ planKey, plan, image, view }: Props) {
  const { boardHeight, boardStyle, transform, size, panMode, pinch } = view
  const corners = plan.cornerDraft ?? START_CORNERS
  const valid = validCorners(corners)
  const overlay = useRef<SVGSVGElement>(null)
  const [drag, setDrag] = useState<number | null>(null)
  const [focused, setFocused] = useState<number | null>(null)
  const px = 1 / transform.scale
  const color = valid ? '#4f46e5' : '#dc2626'
  const points = corners.map(corner => ({ x: corner.x * BOARD_WIDTH, y: corner.y * boardHeight }))

  const move = (index: number, x: number, y: number) => {
    const inside = (n: number) => Math.max(0, Math.min(1, n))
    useReferencePlan.getState().update(planKey, { cornerDraft: corners.map((corner, i) => i === index ? { x: inside(x), y: inside(y) } : corner) as Corners })
  }
  const grab = (event: PointerEvent<SVGGElement>, index: number) => {
    if (panMode || event.button !== 0 || pinch.current) return
    event.stopPropagation()
    setDrag(index)
    overlay.current?.setPointerCapture(event.pointerId)
  }
  const nudge = (event: ReactKeyboardEvent, index: number) => {
    const direction = NUDGE[event.key]
    if (!direction) return
    event.preventDefault()
    const step = event.shiftKey ? 10 : 1
    move(index, corners[index].x + direction[0] * step / plan.image.width, corners[index].y + direction[1] * step / plan.image.height)
  }
  const active = drag ?? focused

  return <>
    <div className="absolute bg-white shadow-2xl" style={boardStyle}>
      <img src={image} alt={t('Reference floor plan')} draggable={false} className="absolute inset-0 h-full w-full select-none" />
      <svg ref={overlay} data-corner-overlay data-valid={valid} viewBox={`0 0 ${BOARD_WIDTH} ${boardHeight}`} preserveAspectRatio="none" className={`absolute inset-0 h-full w-full overflow-visible ${panMode ? 'pointer-events-none' : ''}`}
        onPointerMove={event => {
          // A pinch that started meanwhile moves the view, not the corner
          if (drag === null || pinch.current) return
          const point = normalizedPoint(event, event.currentTarget)
          move(drag, point.x, point.y)
        }}
        onPointerUp={() => setDrag(null)} onPointerCancel={() => setDrag(null)}>
        <path pointerEvents="none" fill="#0b1026" fillOpacity={0.45} fillRule="evenodd" d={`M0 0H${BOARD_WIDTH}V${boardHeight}H0ZM${points.map(p => `${p.x} ${p.y}`).join('L')}Z`} />
        <polygon pointerEvents="none" points={points.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke={color} strokeWidth={2.5 * px} />
        {points.map((point, index) => (
          <g key={index} role="button" tabIndex={0} data-photo-corner={index} aria-label={t(LABELS[index])} className="cursor-move" style={{ outline: 'none' }}
            onFocus={() => setFocused(index)} onBlur={() => setFocused(null)} onPointerDown={event => grab(event, index)} onKeyDown={event => nudge(event, index)}>
            <circle cx={point.x} cy={point.y} r={22 * px} fill="transparent" />
            <circle cx={point.x} cy={point.y} r={(focused === index ? 12 : 9) * px} fill="white" fillOpacity={0.5} stroke={color} strokeWidth={(focused === index ? 4 : 3) * px} />
            <circle cx={point.x} cy={point.y} r={1.5 * px} fill={color} />
          </g>
        ))}
      </svg>
    </div>
    {active !== null && <PlanLoupe image={image} point={corners[active]} boardHeight={boardHeight} transform={transform} viewWidth={size.width} />}
  </>
}
