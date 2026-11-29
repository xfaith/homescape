import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent } from 'react'
import { AlertTriangle, CheckCircle2, Focus, Hand, Plus, Trash2, ZoomIn, ZoomOut } from 'lucide-react'
import { formatNumber, t, tn } from '@/i18n'
import { calibrate, GOOD_ERROR, lineAxis, linePixels, MAX_MEASUREMENTS, MIN_LINE_PX, reshapeImage, straighten, type CalibrationFit, type CalibrationProblem } from '@/model/floorPlanCalibration'
import type { Point2 } from '@/model/floorPlanCoordinates'
import { useFloorPlanEditor } from '@/model/floorPlanEditor'
import { uid } from '@/model/ids'
import { MAX_REFERENCE_WIDTH, MIN_REFERENCE_WIDTH, useReferencePlan, type ReferencePlan, type ScaleMeasurement } from '@/model/referencePlan'
import { formatLength, useUnits, type Units } from '@/model/units'
import { useNight } from '@/scene/useNight'
import { GuideSteps } from './FloorPlanGuide'
import { LengthField, UnitPicker } from './LengthField'
import { BOARD_WIDTH, isField, normalizedPoint, useFloorPlanViewport } from './useFloorPlanViewport'

/** One color per line, shared by the plan and the list */
const COLORS = ['#4f46e5', '#db2777', '#0891b2', '#ea580c', '#16a34a']
/** Magnifier: outer size and border (px) */
const LOUPE = 136
const LOUPE_BORDER = 4

export type ScalePatch = Pick<ReferencePlan, 'width' | 'measurements'> & Partial<Pick<ReferencePlan, 'image' | 'aspect'>>

interface Props {
  sessionKey: string
  plan: ReferencePlan
  image: string
  onApply: (patch: ScalePatch) => void
  onCancel: () => void
}

type End = 'a' | 'b'

const NUDGE: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }

const percent = (n: number) => `${formatNumber(Math.abs(n) * 100, 1, 1)}%`

function problemText(problem: CalibrationProblem, units: Units) {
  switch (problem.code) {
    case 'no-lines': return t('Draw a line to set the scale.')
    case 'no-distance': return t('Enter the length of line {n}, or remove the line.', { n: problem.line + 1 })
    case 'too-short': return t('Line {n} is too short. Draw it again over a longer distance.', { n: problem.line + 1 })
    case 'out-of-range': return t('These lengths make the image {width} wide. It must be between {min} and {max}.', {
      width: formatLength(problem.width, units), min: formatLength(MIN_REFERENCE_WIDTH, units), max: formatLength(MAX_REFERENCE_WIDTH, units),
    })
  }
}

function qualityText(fit: CalibrationFit) {
  const error = percent(fit.maxError)
  switch (fit.quality) {
    case 'single': return t('One measurement cannot be checked. Add a second one to catch mistakes.')
    case 'good': return t('Good: every measurement is within {percent}.', { percent: error })
    case 'check': return t('Check the measurements: one is {percent} off.', { percent: error })
    case 'bad': return t('The measurements do not agree: one is {percent} off. Check each length and end point.', { percent: error })
  }
}

/** Sets the scale of a reference image from one to five lines of known length, on the large 2D surface */
export function ScaleCalibration({ sessionKey, plan, image, onApply, onCancel }: Props) {
  const units = useUnits()
  const night = useNight()
  const [lines, setLines] = useState<ScaleMeasurement[]>(plan.scaleDraft ?? plan.measurements)
  const [selected, setSelected] = useState<string | null>(null)
  const [adding, setAdding] = useState(!(plan.scaleDraft ?? plan.measurements).length)
  /** First point of the line being drawn, and where the pointer (or the dragged end) is */
  const [start, setStart] = useState<Point2 | null>(null)
  const [cursor, setCursor] = useState<Point2 | null>(null)
  const [focused, setFocused] = useState<{ id: string; end: End } | null>(null)
  const [drag, setDrag] = useState<{ id: string; end: End; before: ScaleMeasurement[] } | null>(null)
  const [failed, setFailed] = useState(false)
  const overlay = useRef<SVGSVGElement>(null)
  /** A press while drawing: the second one always ends the line, the first one only when it was dragged */
  const press = useRef<{ x: number; y: number; from: Point2; second: boolean; slop: number } | null>(null)

  const dropDrag = useCallback(() => {
    if (drag) setLines(drag.before)
    setDrag(null)
    setCursor(null)
  }, [drag])

  const cancelPress = useCallback(() => {
    const current = press.current
    press.current = null
    // The first point stays when a pinch interrupts the second press: people zoom in between the two points
    if (current && !current.second) setStart(null)
    dropDrag()
  }, [dropDrag])

  const { viewport, transform, size, boardHeight, boardStyle, handlers, panMode, setPanMode, panning, pinch, fit: fitView, zoomCenter } = useFloorPlanViewport({
    aspect: plan.aspect, image: plan.image, dragPan: adding ? 'none' : 'all', onPinch: cancelPress,
  })
  /** One screen pixel in board units: handles and lines keep their size at every zoom */
  const px = 1 / transform.scale
  const full = lines.length >= MAX_MEASUREMENTS
  const drawing = adding && !full

  // Covers the scene: the 3D toolbars hide and the app's global shortcuts stay off (App.tsx)
  useEffect(() => {
    useFloorPlanEditor.getState().setActiveWorkspace(sessionKey)
    return () => {
      if (useFloorPlanEditor.getState().activeWorkspace === sessionKey) useFloorPlanEditor.getState().setActiveWorkspace(null)
    }
  }, [sessionKey])

  // Lines that are not applied yet stay with the plan, so going to another step and back keeps them
  useEffect(() => {
    if (lines !== plan.measurements && lines !== plan.scaleDraft) useReferencePlan.getState().update(sessionKey, { scaleDraft: lines })
  }, [lines, plan.measurements, plan.scaleDraft, sessionKey])

  const removeLine = useCallback((id: string) => {
    const next = lines.filter(line => line.id !== id)
    setLines(next)
    setSelected(null)
    setFocused(null)
    if (!next.length) setAdding(true)
  }, [lines])

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (isField(event.target)) return
      if (event.key === 'Escape') {
        if (start || drag) {
          press.current = null
          setStart(null)
          dropDrag()
        } else if (adding && lines.length) setAdding(false)
        else if (selected) setSelected(null)
        // Esc never throws away drawn lines; Cancel does
        else if (lines === plan.measurements) onCancel()
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && selected && !drag) {
        event.preventDefault()
        removeLine(selected)
      }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [start, drag, adding, lines, selected, plan.measurements, onCancel, removeLine, dropDrag])

  const moveEnd = (id: string, end: End, point: Point2) => setLines(previous => previous.map(line => line.id === id ? { ...line, [end]: point } : line))

  const finishLine = (from: Point2, to: Point2, touch: boolean) => {
    setStart(null)
    setCursor(null)
    const line: ScaleMeasurement = { id: uid('scale'), a: from, b: to, distance: null }
    if (linePixels(plan, line) < MIN_LINE_PX) return
    setLines([...lines, line])
    setSelected(line.id)
    setAdding(false)
    // Straight on to the length; on touch the keyboard would cover the line that may still need adjusting
    if (!touch) requestAnimationFrame(() => document.getElementById(`length-${line.id}`)?.focus())
  }

  const pointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (!drawing || panMode || event.button !== 0 || pinch.current) return
    event.stopPropagation()
    const point = normalizedPoint(event, event.currentTarget)
    press.current = { x: event.clientX, y: event.clientY, from: start ?? point, second: start !== null, slop: event.pointerType === 'touch' ? 10 : 4 }
    setStart(start ?? point)
    setCursor(start ? straighten(plan, start, point, event.shiftKey) : point)
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const pointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const point = normalizedPoint(event, event.currentTarget)
    if (drag) {
      const line = lines.find(entry => entry.id === drag.id)
      if (!line) return
      const end = straighten(plan, drag.end === 'a' ? line.b : line.a, point, event.shiftKey)
      moveEnd(drag.id, drag.end, end)
      setCursor(end)
    } else if (drawing && (press.current || event.pointerType !== 'touch')) {
      const from = press.current?.from ?? start
      setCursor(from ? straighten(plan, from, point, event.shiftKey) : point)
    }
  }

  const pointerUp = (event: PointerEvent<SVGSVGElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    if (drag) {
      setDrag(null)
      setCursor(null)
      return
    }
    const current = press.current
    if (!current) return
    press.current = null
    const touch = event.pointerType === 'touch'
    if (current.second || Math.hypot(event.clientX - current.x, event.clientY - current.y) > current.slop) {
      finishLine(current.from, straighten(plan, current.from, normalizedPoint(event, event.currentTarget), event.shiftKey), touch)
    } else if (touch) setCursor(null)
  }

  const grab = (event: PointerEvent<SVGGElement>, line: ScaleMeasurement, end: End) => {
    if (panMode || event.button !== 0 || pinch.current) return
    event.stopPropagation()
    setSelected(line.id)
    setDrag({ id: line.id, end, before: lines })
    setCursor(line[end])
    overlay.current?.setPointerCapture(event.pointerId)
  }

  const nudge = (event: ReactKeyboardEvent, line: ScaleMeasurement, end: End) => {
    const direction = NUDGE[event.key]
    if (!direction) return
    event.preventDefault()
    const step = event.shiftKey ? 10 : 1
    const inside = (n: number) => Math.max(0, Math.min(1, n))
    moveEnd(line.id, end, {
      x: inside(line[end].x + direction[0] * step / plan.image.width),
      y: inside(line[end].y + direction[1] * step / plan.image.height),
    })
  }

  const result = calibrate(plan, lines)
  const fit = result.ok ? result.fit : null
  const axes = new Set(lines.map(line => lineAxis(plan, line)))
  const hint = full ? ''
    : !lines.length ? t('Draw along the longest labeled dimension. Click or drag from exactly where its dimension line starts to where it ends.')
    : !axes.has('vertical') ? t('Add a vertical measurement to catch mistakes and a stretched image.')
    : !axes.has('horizontal') ? t('Add a horizontal measurement to catch mistakes and a stretched image.')
    : ''

  const correctImage = () => {
    if (!fit?.stretch) return
    const reshaped = reshapeImage(plan.image, fit.stretch.aspect)
    if (reshaped) onApply({ width: fit.stretch.width, measurements: lines, image: reshaped, aspect: fit.stretch.aspect })
    else setFailed(true)
  }

  const xy = (point: Point2) => ({ x: point.x * BOARD_WIDTH, y: point.y * boardHeight })
  const focusedLine = focused && lines.find(line => line.id === focused.id)
  const loupe = cursor ?? (focused && focusedLine ? focusedLine[focused.end] : null)
  const loupeScale = Math.min(16, Math.max(2, transform.scale * 4))
  const loupeCenter = LOUPE / 2 - LOUPE_BORDER
  // On the side away from the point, so it never covers what is being measured
  const loupeRight = loupe !== null && transform.x + loupe.x * BOARD_WIDTH * transform.scale < size.width / 2
  const nextColor = COLORS[lines.length % COLORS.length]
  const iconButton = 'grid h-10 w-10 place-items-center rounded-lg border border-line bg-surface'

  return (
    <section data-calibration data-night={night} className="pointer-events-auto fixed inset-x-0 bottom-0 top-16 z-[45] flex flex-col bg-ground text-ink lg:right-(--panel) lg:z-[26]" aria-label={t('Calibrate scale')}>
      <header className="flex items-center gap-1 border-b border-line bg-card px-3 py-2">
        <strong className="mr-auto min-w-0 truncate px-1 text-sm">{t('Calibrate scale')}</strong>
        <button type="button" aria-pressed={panMode} title={`${t('Pan')} (Space)`} aria-label={t('Pan')} onClick={() => setPanMode(value => !value)} className={`grid h-10 w-10 place-items-center rounded-lg border ${panMode ? 'border-brand bg-brand-50 text-brand' : 'border-line bg-surface'}`}><Hand size={15} /></button>
        <button type="button" title={t('Fit to view')} aria-label={t('Fit to view')} onClick={fitView} className={iconButton}><Focus size={15} /></button>
        <button type="button" title={t('Zoom out')} aria-label={t('Zoom out')} onClick={() => zoomCenter(1 / 1.25)} className={iconButton}><ZoomOut size={15} /></button>
        <button type="button" title={t('Zoom in')} aria-label={t('Zoom in')} onClick={() => zoomCenter(1.25)} className={iconButton}><ZoomIn size={15} /></button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div ref={viewport} data-calibration-viewport {...handlers} onContextMenu={event => event.preventDefault()}
          className={`relative min-h-0 min-w-0 flex-1 touch-none overflow-hidden ${panning ? 'cursor-grabbing' : panMode || !drawing ? 'cursor-grab' : ''}`}>
          <div data-calibration-board className="absolute bg-white shadow-2xl" style={boardStyle}>
            <img src={image} alt={t('Reference floor plan')} draggable={false} className="absolute inset-0 h-full w-full select-none" />
            <svg ref={overlay} data-calibration-overlay viewBox={`0 0 ${BOARD_WIDTH} ${boardHeight}`} preserveAspectRatio="none"
              className={`absolute inset-0 h-full w-full overflow-visible ${panMode ? 'pointer-events-none' : drawing ? 'cursor-crosshair' : ''}`}
              onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={cancelPress}
              onPointerLeave={() => { if (!press.current && !drag) setCursor(null) }}>
              {drawing && <rect width={BOARD_WIDTH} height={boardHeight} fill="transparent" />}
              {lines.map((line, index) => {
                const a = xy(line.a), b = xy(line.b)
                const color = COLORS[index % COLORS.length]
                const active = selected === line.id
                // While drawing, the other lines let presses through: the next line often starts at the same corner
                return <g key={line.id} data-calibration-line={index + 1} pointerEvents={drawing ? 'none' : undefined}>
                  <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="white" strokeWidth={(active ? 7 : 5) * px} strokeOpacity={0.85} />
                  <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={color} strokeWidth={(active ? 4 : 2.5) * px} />
                  <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="transparent" strokeWidth={20 * px} className="cursor-pointer" onClick={() => setSelected(line.id)} />
                  <g pointerEvents="none" transform={`translate(${(a.x + b.x) / 2} ${(a.y + b.y) / 2}) scale(${px})`}>
                    <circle r={11} fill={color} stroke="white" strokeWidth={2} />
                    <text textAnchor="middle" dominantBaseline="central" fontSize={12} fontWeight="bold" fill="white">{index + 1}</text>
                  </g>
                  {(['a', 'b'] as const).map(end => {
                    const point = end === 'a' ? a : b
                    const isFocused = focused?.id === line.id && focused.end === end
                    return <g key={end} role="button" tabIndex={drawing ? -1 : 0} data-calibration-end={end} className="cursor-move" style={{ outline: 'none' }}
                      aria-label={end === 'a' ? t('Start of line {n}: move it with the arrow keys', { n: index + 1 }) : t('End of line {n}: move it with the arrow keys', { n: index + 1 })}
                      onFocus={() => { setFocused({ id: line.id, end }); setSelected(line.id) }} onBlur={() => setFocused(null)}
                      onKeyDown={event => nudge(event, line, end)} onPointerDown={event => grab(event, line, end)}>
                      <circle cx={point.x} cy={point.y} r={20 * px} fill="transparent" />
                      <circle cx={point.x} cy={point.y} r={(isFocused ? 10 : 7) * px} fill="white" fillOpacity={0.5} stroke={color} strokeWidth={(isFocused ? 4 : 2.5) * px} />
                      <circle cx={point.x} cy={point.y} r={1.5 * px} fill={color} />
                    </g>
                  })}
                </g>
              })}
              {start && <g pointerEvents="none">
                {cursor && <line x1={xy(start).x} y1={xy(start).y} x2={xy(cursor).x} y2={xy(cursor).y} stroke={nextColor} strokeWidth={3 * px} strokeDasharray={`${8 * px} ${5 * px}`} />}
                <circle cx={xy(start).x} cy={xy(start).y} r={6 * px} fill="white" stroke={nextColor} strokeWidth={3 * px} />
              </g>}
            </svg>
          </div>
          {loupe && <div data-calibration-loupe aria-hidden="true" className={`pointer-events-none absolute top-3 overflow-hidden rounded-full border-card bg-white shadow-xl ${loupeRight ? 'right-3' : 'left-3'}`} style={{ width: LOUPE, height: LOUPE, borderWidth: LOUPE_BORDER }}>
            <img src={image} alt="" draggable={false} className="absolute left-0 top-0 max-w-none" style={{
              width: BOARD_WIDTH, height: boardHeight, transformOrigin: 'top left',
              transform: `translate(${loupeCenter - xy(loupe).x * loupeScale}px, ${loupeCenter - xy(loupe).y * loupeScale}px) scale(${loupeScale})`,
            }} />
            <i className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 bg-red-500/80" />
            <i className="absolute left-0 top-1/2 h-px w-full -translate-y-1/2 bg-red-500/80" />
          </div>}
          <p className="pointer-events-none absolute bottom-3 left-1/2 hidden w-max max-w-[90%] -translate-x-1/2 rounded-full bg-card/90 px-4 py-2 text-center text-xs text-ink-2 shadow lg:block">
            {drawing ? t('Click both ends or drag · Shift keeps the line straight · wheel to zoom') : t('Drag an end to adjust it · arrow keys move it one pixel (Shift: ten)')}
          </p>
        </div>

        {/* A fixed height on narrow screens: a growing list would resize the plan and reset its zoom */}
        <aside className="flex h-[48%] shrink-0 flex-col border-t border-line bg-card lg:h-auto lg:w-80 lg:border-l lg:border-t-0">
          <div className="grid min-h-0 flex-1 grid-cols-1 content-start gap-3 overflow-y-auto p-3 text-xs">
            <div className="lg:hidden"><GuideSteps planKey={sessionKey} /></div>
            <UnitPicker />
            {hint && <p className="text-ink-2">{hint}</p>}
            {!lines.length && <p className="text-ink-3">{t('Measure between the same wall faces as the plan. Mixing inside faces and wall centers changes a room by 10 to 20 cm (4 to 8 in).')}</p>}
            {lines.map((line, index) => {
              const deviation = fit && fit.quality !== 'single' ? fit.errors[index] : null
              return <div key={line.id} data-calibration-row={index + 1} onPointerDown={() => setSelected(line.id)}
                className={`flex items-start gap-2 rounded-lg border p-2 ${selected === line.id ? 'border-brand' : 'border-line'}`}>
                <span className="mt-2 grid h-6 w-6 shrink-0 place-items-center rounded-full font-bold text-white" style={{ background: COLORS[index % COLORS.length] }}>{index + 1}</span>
                <div className="min-w-0 flex-1">
                  <LengthField id={`length-${line.id}`} hideLabel label={t('Length of line {n}', { n: index + 1 })} value={line.distance}
                    onLive={distance => setLines(previous => previous.map(entry => entry.id === line.id ? { ...entry, distance } : entry))} />
                  {deviation !== null && <p data-calibration-error className={Math.abs(deviation) > GOOD_ERROR ? 'text-orange-500' : 'text-ink-3'}>{t('{percent} off', { percent: percent(deviation) })}</p>}
                  {fit?.suspect === index && <p data-calibration-suspect className="font-semibold text-orange-500">{t('Only this line disagrees with the others.')}</p>}
                </div>
                <button type="button" title={t('Remove line {n}', { n: index + 1 })} aria-label={t('Remove line {n}', { n: index + 1 })} onClick={() => removeLine(line.id)} className="grid h-10 w-10 shrink-0 place-items-center rounded-lg text-ink-3 hover:text-red-500"><Trash2 size={15} /></button>
              </div>
            })}
            {lines.length > 0 && (full
              ? <p className="text-ink-3">{tn(MAX_MEASUREMENTS, 'You can add up to {count} measurement.', 'You can add up to {count} measurements.')}</p>
              : <button type="button" data-calibration-add aria-pressed={adding} onClick={() => { setStart(null); setAdding(value => !value) }} className={`flex min-h-10 items-center justify-center gap-1 rounded-lg border px-2 font-semibold ${adding ? 'border-brand bg-brand-50 text-brand' : 'border-line'}`}><Plus size={14} />{t('Add measurement')}</button>)}
            {fit?.stretch && <div data-calibration-stretch className="grid gap-2 rounded-lg border border-orange-400/60 p-2">
              <p>{t('Horizontal and vertical scales differ by {percent}. If all lengths are right, the image is stretched.', { percent: percent(fit.stretch.difference) })}</p>
              <button type="button" onClick={correctImage} className="min-h-10 rounded-lg border border-orange-400 px-2 font-semibold">{t('Correct image and apply')}</button>
            </div>}
            {failed && <p role="alert" className="text-red-500">{t('The image could not be corrected.')}</p>}
          </div>
          <footer className="grid gap-2 border-t border-line p-3 text-xs">
            <div role="status" data-calibration-status={result.ok ? result.fit.quality : result.problem.code} className="flex gap-2">
              {fit && (fit.quality === 'good' ? <CheckCircle2 size={16} className="shrink-0 text-green-500" /> : <AlertTriangle size={16} className={`shrink-0 ${fit.quality === 'bad' ? 'text-red-500' : 'text-orange-400'}`} />)}
              <div>
                <p>{result.ok ? qualityText(result.fit) : problemText(result.problem, units)}</p>
                {fit && <p className="text-ink-3">{t('Reference width')}: {formatLength(fit.width, units)}</p>}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={onCancel} className="min-h-10 rounded-lg border border-line px-2">{t('Cancel')}</button>
              <button type="button" disabled={!fit} onClick={() => { if (fit) onApply({ width: fit.width, measurements: lines }) }} className="min-h-10 rounded-lg bg-brand px-2 font-semibold text-white disabled:opacity-40">{t('Apply scale')}</button>
            </div>
          </footer>
        </aside>
      </div>
    </section>
  )
}
