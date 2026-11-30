import type { Point2, ViewportTransform } from '@/model/floorPlanCoordinates'
import { BOARD_WIDTH } from './useFloorPlanViewport'

/** Outer size and border (px) */
const SIZE = 136
const BORDER = 4

/** Magnifier for placing a point exactly, on the side away from the point so it never covers what is being looked at */
export function PlanLoupe({ image, point, boardHeight, transform, viewWidth }: { image: string; point: Point2; boardHeight: number; transform: ViewportTransform; viewWidth: number }) {
  const scale = Math.min(16, Math.max(2, transform.scale * 4))
  const center = SIZE / 2 - BORDER
  const right = transform.x + point.x * BOARD_WIDTH * transform.scale < viewWidth / 2
  return (
    <div data-plan-loupe aria-hidden="true" className={`pointer-events-none absolute top-3 overflow-hidden rounded-full border-card bg-white shadow-xl ${right ? 'right-3' : 'left-3'}`} style={{ width: SIZE, height: SIZE, borderWidth: BORDER }}>
      <img src={image} alt="" draggable={false} className="absolute left-0 top-0 max-w-none" style={{
        width: BOARD_WIDTH, height: boardHeight, transformOrigin: 'top left',
        transform: `translate(${center - point.x * BOARD_WIDTH * scale}px, ${center - point.y * boardHeight * scale}px) scale(${scale})`,
      }} />
      <i className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 bg-red-500/80" />
      <i className="absolute left-0 top-1/2 h-px w-full -translate-y-1/2 bg-red-500/80" />
    </div>
  )
}
