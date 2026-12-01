import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent } from 'react'
import { Camera, Crop, Focus, Hand, RotateCcw, RotateCw, TrianglesCenterlineDashedVertical, X, ZoomIn, ZoomOut } from 'lucide-react'
import { formatNumber, msg, t } from '@/i18n'
import { useFloorPlanEditor } from '@/model/floorPlanEditor'
import { applyImageAdjustment, canResetImage, isAdjusted, MAX_STRAIGHTEN, MIN_CROP, mirrored, NO_ADJUSTMENT, resetImage, START_CORNERS, straightenPhoto, turnCrop, turnedFrame, validCorners } from '@/model/floorPlanImage'
import { useReferencePlan, type ImageAdjustment, type ReferencePlan } from '@/model/referencePlan'
import { useNight } from '@/scene/useNight'
import { FloorCheck, GuideSteps } from './FloorPlanGuide'
import { PhotoCorners } from './PhotoCorners'
import { openStep } from './useFloorPlanGuide'
import { BOARD_WIDTH, isField, normalizedPoint, useFloorPlanViewport } from './useFloorPlanViewport'
import { useSurfaceFocus } from './useSurfaceFocus'

/** Crop handles: which edges each one moves (-1 left or top, 1 right or bottom) */
const HANDLES = [
  { id: 'nw', x: -1, y: -1, label: msg('Top left corner of the crop'), cursor: 'nwse-resize' },
  { id: 'n', x: 0, y: -1, label: msg('Top edge of the crop'), cursor: 'ns-resize' },
  { id: 'ne', x: 1, y: -1, label: msg('Top right corner of the crop'), cursor: 'nesw-resize' },
  { id: 'e', x: 1, y: 0, label: msg('Right edge of the crop'), cursor: 'ew-resize' },
  { id: 'se', x: 1, y: 1, label: msg('Bottom right corner of the crop'), cursor: 'nwse-resize' },
  { id: 's', x: 0, y: 1, label: msg('Bottom edge of the crop'), cursor: 'ns-resize' },
  { id: 'sw', x: -1, y: 1, label: msg('Bottom left corner of the crop'), cursor: 'nesw-resize' },
  { id: 'w', x: -1, y: 0, label: msg('Left edge of the crop'), cursor: 'ew-resize' },
] as const
type Handle = (typeof HANDLES)[number]

const NUDGE: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }

/** The crop with the handle's edges moved to a point */
function resized({ x, y, w, h }: ImageAdjustment['crop'], handle: Handle, to: { x: number; y: number }): ImageAdjustment['crop'] {
  let x0 = x, y0 = y, x1 = x + w, y1 = y + h
  if (handle.x < 0) x0 = Math.max(0, Math.min(x1 - MIN_CROP, to.x))
  if (handle.x > 0) x1 = Math.min(1, Math.max(x0 + MIN_CROP, to.x))
  if (handle.y < 0) y0 = Math.max(0, Math.min(y1 - MIN_CROP, to.y))
  if (handle.y > 0) y1 = Math.min(1, Math.max(y0 + MIN_CROP, to.y))
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

interface Props {
  planKey: string
  plan: ReferencePlan
  image: string
}

/** First step: crop, turn and straighten the uploaded image on the large 2D surface */
export function ReferenceImageEditor({ planKey, plan, image }: Props) {
  const night = useNight()
  const surface = useSurfaceFocus<HTMLElement>()
  const hasWork = useFloorPlanEditor(s => Boolean(s.sessions[planKey]?.rooms))
  // Kept with the plan, so looking at another step does not lose it
  const adjustment = plan.imageDraft ?? NO_ADJUSTMENT
  const { mirror, turns, angle, crop } = adjustment
  const corners = plan.cornerDraft
  const adjusted = isAdjusted(adjustment)
  const change = (patch: Partial<ImageAdjustment>) => {
    setFailed(false)
    useReferencePlan.getState().update(planKey, { imageDraft: { ...adjustment, ...patch } })
  }
  const [failed, setFailed] = useState(false)
  const [drag, setDrag] = useState<Handle | null>(null)
  const overlay = useRef<SVGSVGElement>(null)
  const frame = turnedFrame(plan.aspect, adjustment)
  const view = useFloorPlanViewport({
    aspect: corners ? plan.aspect : frame.w / frame.h, image: plan.image, dragPan: 'all', onPinch: () => setDrag(null),
  })
  const { viewport, transform, boardHeight, boardStyle, handlers, panMode, setPanMode, panning, pinch, fit, zoomCenter } = view
  const px = 1 / transform.scale
  const close = () => useReferencePlan.getState().update(planKey, { open: false })

  useEffect(() => {
    useFloorPlanEditor.getState().setActiveWorkspace(planKey)
    return () => {
      if (useFloorPlanEditor.getState().activeWorkspace === planKey) useFloorPlanEditor.getState().setActiveWorkspace(null)
    }
  }, [planKey])
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isField(event.target)) useReferencePlan.getState().update(planKey, { open: false })
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [planKey])

  const turn = (by: 1 | -1) => {
    let next = crop
    for (let i = 0; i < (by === 1 ? 1 : 3); i++) next = turnCrop(next)
    change({ turns: (turns + by + 4) % 4, crop: next })
  }
  const grab = (event: PointerEvent<SVGGElement>, handle: Handle) => {
    if (panMode || event.button !== 0 || pinch.current) return
    event.stopPropagation()
    setDrag(handle)
    overlay.current?.setPointerCapture(event.pointerId)
  }
  const nudge = (event: ReactKeyboardEvent, handle: Handle) => {
    const direction = NUDGE[event.key]
    if (!direction) return
    event.preventDefault()
    const step = event.shiftKey ? 0.02 : 0.002
    const edge = { x: handle.x < 0 ? crop.x : crop.x + crop.w, y: handle.y < 0 ? crop.y : crop.y + crop.h }
    change({ crop: resized(crop, handle, { x: edge.x + direction[0] * step, y: edge.y + direction[1] * step }) })
  }
  const setCorners = (cornerDraft: typeof corners) => {
    setFailed(false)
    useReferencePlan.getState().update(planKey, { cornerDraft })
  }
  // Stays in this step: the result should be looked at, and often cropped
  const straighten = () => { if (corners) setFailed(!straightenPhoto(planKey, corners)) }
  const next = () => {
    if (applyImageAdjustment(planKey, adjustment)) openStep(planKey, 'scale')
    else setFailed(true)
  }

  const box = { x: crop.x * BOARD_WIDTH, y: crop.y * boardHeight, w: crop.w * BOARD_WIDTH, h: crop.h * boardHeight }
  const imageWidth = BOARD_WIDTH / frame.w
  const iconButton = 'grid h-10 w-10 place-items-center rounded-lg border border-line bg-surface'

  return (
    <section ref={surface} tabIndex={-1} style={{ outline: 'none' }} data-image-editor data-night={night} className="pointer-events-auto fixed inset-x-0 bottom-0 top-16 z-[45] flex flex-col bg-ground text-ink lg:right-(--panel) lg:z-[26]" aria-label={t('Prepare the image')}>
      <header className="flex items-center gap-1 border-b border-line bg-card px-3 py-2">
        <strong className="mr-auto min-w-0 truncate px-1 text-sm">{t('Prepare the image')}</strong>
        <button type="button" aria-pressed={panMode} title={`${t('Pan')} (Space)`} aria-label={t('Pan')} onClick={() => setPanMode(value => !value)} className={`grid h-10 w-10 place-items-center rounded-lg border ${panMode ? 'border-brand bg-brand-50 text-brand' : 'border-line bg-surface'}`}><Hand size={15} /></button>
        <button type="button" title={t('Fit to view')} aria-label={t('Fit to view')} onClick={fit} className={iconButton}><Focus size={15} /></button>
        <button type="button" title={t('Zoom out')} aria-label={t('Zoom out')} onClick={() => zoomCenter(1 / 1.25)} className={iconButton}><ZoomOut size={15} /></button>
        <button type="button" title={t('Zoom in')} aria-label={t('Zoom in')} onClick={() => zoomCenter(1.25)} className={iconButton}><ZoomIn size={15} /></button>
        <button type="button" title={`${t('Return to 3D')} (Esc)`} aria-label={t('Return to 3D')} onClick={close} className={iconButton}><X size={15} /></button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div ref={viewport} {...handlers} onContextMenu={event => event.preventDefault()}
          className={`relative min-h-0 min-w-0 flex-1 touch-none overflow-hidden ${panning ? 'cursor-grabbing' : 'cursor-grab'}`}>
          {corners ? <PhotoCorners planKey={planKey} plan={plan} image={image} view={view} /> : <div className="absolute overflow-visible bg-white shadow-2xl" style={boardStyle}>
            <div className="absolute inset-0 overflow-hidden">
              <img src={image} alt={t('Reference floor plan')} draggable={false} className="absolute left-1/2 top-1/2 max-w-none select-none"
                style={{ width: imageWidth, height: imageWidth / plan.aspect, transform: `translate(-50%, -50%) rotate(${turns * 90 + angle}deg) scaleX(${mirror ? -1 : 1})` }} />
            </div>
            <svg ref={overlay} data-image-overlay viewBox={`0 0 ${BOARD_WIDTH} ${boardHeight}`} preserveAspectRatio="none" className={`absolute inset-0 h-full w-full overflow-visible ${panMode ? 'pointer-events-none' : ''}`}
              onPointerMove={event => { if (drag) change({ crop: resized(crop, drag, normalizedPoint(event, event.currentTarget)) }) }}
              onPointerUp={() => setDrag(null)} onPointerCancel={() => setDrag(null)}>
              {/* Straight lines to compare the walls with */}
              {angle !== 0 && <g pointerEvents="none" stroke="#4f46e5" strokeOpacity={0.35} strokeWidth={px}>
                {[1, 2, 3, 4, 5, 6, 7].map(i => <g key={i}>
                  <line x1={BOARD_WIDTH * i / 8} y1={0} x2={BOARD_WIDTH * i / 8} y2={boardHeight} />
                  <line x1={0} y1={boardHeight * i / 8} x2={BOARD_WIDTH} y2={boardHeight * i / 8} />
                </g>)}
              </g>}
              <path pointerEvents="none" fill="#0b1026" fillOpacity={0.5} fillRule="evenodd" d={`M0 0H${BOARD_WIDTH}V${boardHeight}H0ZM${box.x} ${box.y}h${box.w}v${box.h}h${-box.w}Z`} />
              <rect pointerEvents="none" x={box.x} y={box.y} width={box.w} height={box.h} fill="none" stroke="#4f46e5" strokeWidth={2 * px} />
              {HANDLES.map(handle => {
                const cx = box.x + box.w * (handle.x + 1) / 2, cy = box.y + box.h * (handle.y + 1) / 2
                return <g key={handle.id} role="button" tabIndex={0} data-crop-handle={handle.id} aria-label={t(handle.label)} style={{ cursor: handle.cursor }} className="[outline:none] focus-visible:[&>circle:last-child]:fill-indigo-600"
                  onPointerDown={event => grab(event, handle)} onKeyDown={event => nudge(event, handle)}>
                  <circle cx={cx} cy={cy} r={20 * px} fill="transparent" />
                  <circle cx={cx} cy={cy} r={7 * px} fill="white" stroke="#4f46e5" strokeWidth={2.5 * px} />
                </g>
              })}
            </svg>
          </div>}
        </div>
        <aside className="flex h-[48%] shrink-0 flex-col border-t border-line bg-card lg:h-auto lg:w-80 lg:border-l lg:border-t-0">
          <div className="grid min-h-0 flex-1 grid-cols-1 content-start gap-3 overflow-y-auto p-3 text-xs">
            <div className="lg:hidden"><GuideSteps planKey={planKey} /></div>
            <FloorCheck planKey={planKey} />
            <div role="group" aria-label={t('Kind of image')} className="grid grid-cols-2 gap-1 rounded-lg border border-line bg-surface p-1">
              <button type="button" data-image-mode="crop" aria-pressed={!corners} onClick={() => setCorners(null)} className={`flex min-h-10 items-center justify-center gap-1.5 rounded px-1 ${corners ? 'text-ink-2' : 'bg-brand text-white'}`}><Crop size={14} className="shrink-0" />{t('Scan or drawing')}</button>
              <button type="button" data-image-mode="corners" aria-pressed={Boolean(corners)} disabled={adjusted} onClick={() => setCorners(corners ?? START_CORNERS)} className={`flex min-h-10 items-center justify-center gap-1.5 rounded px-1 disabled:opacity-40 ${corners ? 'bg-brand text-white' : 'text-ink-2'}`}><Camera size={14} className="shrink-0" />{t('Angled photo')}</button>
            </div>
            {adjusted && !corners && <p className="text-ink-3">{t('To straighten a photo, apply or discard the changes below first.')}</p>}
            {corners && <>
              <p className="text-ink-2">{t('Drag the four points to the outer corners of the plan, or of the sheet it is drawn on. Use corners that form a rectangle on paper.')}</p>
              <p className="text-ink-3">{t('Proportions are estimated from the photo. In the next step, measure one horizontal and one vertical length to correct them. A curled or folded sheet stays distorted.')}</p>
              {!validCorners(corners) && <p role="alert" data-corners-invalid className="text-miss">{t('The points must form a four-sided shape without crossing lines, in the order shown.')}</p>}
              {plan.scaleSource !== 'none' && <p className="text-warn">{t('Straightening changes the scale, so you need to confirm it again. Your measurements are kept where possible.')}</p>}
              <button type="button" onClick={() => setCorners(START_CORNERS)} className="min-h-10 rounded-lg border border-line px-2">{t('Reset points')}</button>
            </>}
            {!corners && <><p className="text-ink-2">{t('Crop to the plan, turn it upright and straighten it, so walls are horizontal and vertical. Keep one labeled dimension in view for the next step.')}</p>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => turn(-1)} className="flex min-h-10 items-center justify-center gap-2 rounded-lg border border-line px-2"><RotateCcw size={14} />{t('Turn left')}</button>
              <button type="button" onClick={() => turn(1)} className="flex min-h-10 items-center justify-center gap-2 rounded-lg border border-line px-2"><RotateCw size={14} />{t('Turn right')}</button>
            </div>
            <button type="button" data-image-mirror onClick={() => change(mirrored(adjustment))} className="flex min-h-10 items-center justify-center gap-2 rounded-lg border border-line px-2"><TrianglesCenterlineDashedVertical size={14} />{t('Mirror left to right')}</button>
            <p className="text-ink-3">{t('Mirror the image if your home is laid out the other way around. Text is mirrored too, but measuring still works.')}</p>
            <label className="grid gap-1">
              <span className="flex justify-between font-semibold text-ink-2">{t('Straighten')}<span className="font-mono">{formatNumber(angle, 1, 1)}°</span></span>
              <input data-image-angle type="range" min={-MAX_STRAIGHTEN} max={MAX_STRAIGHTEN} step={0.1} value={angle} onChange={event => change({ angle: Number(event.target.value) })} />
            </label>
            {adjusted && <button type="button" onClick={() => change(NO_ADJUSTMENT)} className="min-h-10 rounded-lg border border-line px-2">{t('Discard these changes')}</button>}
            </>}
            {canResetImage(plan) && <button type="button" data-image-reset onClick={() => setFailed(!resetImage(planKey))} className="min-h-10 rounded-lg border border-line px-2">{t('Go back to the whole uploaded image')}</button>}
            {hasWork && (adjusted || corners || canResetImage(plan)) && <p className="text-ink-3">{t('Your corrections move with the image. Undo steps are cleared, and rooms need to be detected again.')}</p>}
            {failed && <p role="alert" className="text-miss">{t('The image cannot be changed this way: the part that is left would be too small or too large.')}</p>}
          </div>
          <footer className="border-t border-line p-3">
            {corners
              ? <button type="button" data-photo-straighten disabled={!validCorners(corners)} onClick={straighten} className="min-h-10 w-full rounded-lg bg-brand px-2 text-sm font-semibold text-white disabled:opacity-40">{t('Straighten photo')}</button>
              : <button type="button" data-image-next onClick={next} className="min-h-10 w-full rounded-lg bg-brand px-2 text-sm font-semibold text-white">{adjusted ? t('Apply and continue') : t('Continue')}</button>}
          </footer>
        </aside>
      </div>
    </section>
  )
}
