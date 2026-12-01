import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { Eraser, Eye, EyeOff, Focus, Hand, Info, Magnet, MousePointer2, Pipette, Redo2, SquareDashed, Undo2, X, ZoomIn, ZoomOut } from 'lucide-react'
import { msg, t } from '@/i18n'
import { positive, type Point2 } from '@/model/floorPlanCoordinates'
import { isOutdoorSpace, spaceOf, type BoundaryEdit, type BoundaryTool, type DetectedRoom } from '@/model/floorPlanDetection'
import type { PlanGap } from '@/model/floorPlanGaps'
import type { PlanArea } from '@/model/floorPlanGuide'
import type { ReferencePlan } from '@/model/referencePlan'
import { formatThickness, useUnits } from '@/model/units'
import { useNight } from '@/scene/useNight'
import { roomLabel } from './floorPlanLabels'
import { usePanel } from './panelState'
import { BOARD_WIDTH, isField, normalizedPoint, useFloorPlanViewport } from './useFloorPlanViewport'
import { useSurfaceFocus } from './useSurfaceFocus'
import { useWheelScrollX } from './useWheelScrollX'
import { useWide } from './useWide'

const colors: Record<BoundaryTool, string> = {
  wall: '#ef4444', outdoor: '#84cc16', door: '#f97316', opening: '#eab308', window: '#3b82f6', erase: '#ffffff', virtual: '#14b8a6',
}

type Tool = BoundaryTool | 'select'

const TOOL_LABEL: Record<Tool, string> = {
  select: msg('Select room'),
  wall: msg('Add wall'),
  outdoor: msg('Outdoor boundary'),
  door: msg('Add door'),
  opening: msg('Wall opening'),
  window: msg('Add window'),
  virtual: msg('Virtual boundary'),
  erase: msg('Erase'),
}

const TOOLS = ['select', 'wall', 'outdoor', 'door', 'opening', 'window', 'virtual', 'erase'] as const

/** One key per tool (shown in the button title): V select, W wall, O outdoor, D door, G gap, N window, B boundary, E erase */
const TOOL_KEY: Record<Tool, string> = { select: 'v', wall: 'w', outdoor: 'o', door: 'd', opening: 'g', window: 'n', virtual: 'b', erase: 'e' }

interface Props {
  plan: ReferencePlan
  image: string
  wallMask: string
  rooms: DetectedRoom[] | null
  selectedRoom: number | null
  tool: Tool
  thicknessM: number
  snap: boolean
  showWalls: boolean
  canUndo: boolean
  canRedo: boolean
  busy?: boolean
  /** Shows a result that was not chosen yet: it can be looked at, not edited */
  readOnly?: boolean
  /** Part of the plan to show, and to mark unless it is `plain`; a new object shows it again */
  focus: { area: PlanArea; plain?: boolean } | null
  /** The next click picks the wall color; 'background' after a click beside the walls */
  picking: 'off' | 'on' | 'background'
  /** Why a clicked place is no room: its area and gaps on the plan, and the explanation */
  asked: { point: Point2; path: string; gaps: PlanGap[]; card: ReactNode } | null
  /** Actions of the selected room, shown next to it */
  actions: ReactNode
  onTool: (tool: Tool) => void
  onThicknessM: (value: number) => void
  onSnap: (value: boolean) => void
  onShowWalls: (show: boolean) => void
  onSelectRoom: (id: number) => void
  onPick: (point: Point2) => void
  onPickCancel: () => void
  /** A place that is no room was clicked */
  onAsk: (point: Point2) => void
  onAskClose: () => void
  onBoundary: (edit: BoundaryEdit) => void
  onUndo: () => void
  onRedo: () => void
  onCancel: () => void
  onReturn: () => void
}

const ACTIONS_WIDTH = 256
/** One step of the keyboard cursor on the screen (px): finer on the plan when zoomed in. Larger with Shift. */
const CURSOR_STEP = 10
const CURSOR_FAST = 5
const ARROWS: Record<string, [x: number, y: number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
/** Corner that the explanation of an area covers, with some space around it */
const ANSWER_SIZE = { width: 330, height: 440 }

export function FloorPlanWorkspace({ plan, image, wallMask, rooms, selectedRoom, tool, thicknessM, snap, showWalls, canUndo, canRedo, busy = false, readOnly = false, focus, picking, asked, actions, onTool, onThicknessM, onSnap, onShowWalls, onSelectRoom, onPick, onPickCancel, onAsk, onAskClose, onBoundary, onUndo, onRedo, onCancel, onReturn }: Props) {
  const units = useUnits()
  // Rendered into the body, outside the app element that carries the theme
  const night = useNight()
  const [showImage, setShowImage] = useState(true)
  const [showRooms, setShowRooms] = useState(true)
  const [legendOpen, setLegendOpen] = useState(false)
  const [draft, setDraft] = useState<BoundaryEdit | null>(null)
  const stroke = useRef<BoundaryEdit | null>(null)
  const pressed = useRef<Point2 | null>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  const tools = useWheelScrollX<HTMLDivElement>()
  const surface = useSurfaceFocus<HTMLElement>()
  const isWide = useWide(), panelOpen = usePanel(s => s.open), sheet = usePanel(s => s.sheet)
  /** Where the keyboard is on the plan, while the plan has the focus */
  const [cursor, setCursor] = useState<Point2 | null>(null)
  /** The stroke in progress was started with the keyboard: the pointer must not move its end */
  const byKeyboard = useRef(false)
  const cancelStroke = useCallback(() => {
    stroke.current = null
    byKeyboard.current = false
    setDraft(null)
  }, [])

  // View transforms affect presentation only. All edits remain normalized to
  // the source image so fitting, panning and zooming cannot change generation.
  const { viewport, boardHeight, boardStyle, handlers, panMode, setPanMode, panning, pinch, fit, zoomCenter, showArea, reveal, transform, size } = useFloorPlanViewport({
    aspect: plan.aspect, image: plan.image, dragPan: tool === 'select' ? 'touch' : 'none', onPinch: cancelStroke,
  })
  // The overlay uses the image's own proportions, so room labels and strokes are not stretched on wide or tall plans.
  const yScale = boardHeight / 1000

  /** How much of the plan's view the toolbar covers (wide screens) */
  const covered = useCallback(() => Math.max(0, (toolbar.current?.getBoundingClientRect().bottom ?? 0) - (viewport.current?.getBoundingClientRect().top ?? 0)), [viewport])

  useEffect(() => {
    if (!focus) return
    showArea(focus.area, { top: covered(), bottom: 0 })
  }, [focus, showArea, covered])

  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      // Typing in the side panel (a room name with spaces, a number field) keeps its normal keys
      if (isField(event.target)) return
      const mod = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()
      if (mod && (key === 'z' || key === 'y')) {
        event.preventDefault()
        if (readOnly || busy) return
        if (key === 'y' || event.shiftKey) onRedo()
        else onUndo()
      } else if (event.key === 'Escape') {
        // Esc first drops a stroke in progress, then picking a color, then the explanation, then leaves the workspace
        if (stroke.current) cancelStroke()
        else if (picking !== 'off') onPickCancel()
        else if (asked) onAskClose()
        else onReturn()
      } else if (!mod && !event.altKey && rooms !== null && !readOnly) {
        const next = TOOLS.find(value => TOOL_KEY[value] === event.key.toLowerCase())
        if (next) {
          if (byKeyboard.current) cancelStroke()
          setPanMode(false)
          onTool(next)
        }
      }
    }
    window.addEventListener('keydown', down)
    return () => window.removeEventListener('keydown', down)
  }, [onReturn, onUndo, onRedo, onTool, onAskClose, onPickCancel, picking, asked, cancelStroke, rooms, readOnly, busy, setPanMode])

  // The SVG is stretched to the board with preserveAspectRatio="none", so
  // its rendered bounds are the authoritative image coordinate frame.
  const normalized = (event: PointerEvent<SVGSVGElement>): Point2 => normalizedPoint(event, event.currentTarget)

  const strokeTo = (edit: BoundaryEdit, point: Point2): BoundaryEdit => {
    if (!snap) return { ...edit, to: point }
    const level = Math.abs(point.x - edit.from.x) * BOARD_WIDTH >= Math.abs(point.y - edit.from.y) * boardHeight
    return { ...edit, to: level ? { x: point.x, y: edit.from.y } : { x: edit.from.x, y: point.y } }
  }
  /** Ends the stroke. Without a length it is no boundary: it would add a dot that changes detection unexpectedly. */
  const endStroke = (edit: BoundaryEdit) => {
    cancelStroke()
    if (Math.hypot((edit.to.x - edit.from.x) * BOARD_WIDTH, (edit.to.y - edit.from.y) * boardHeight) * transform.scale >= 3) onBoundary(edit)
  }

  // Room actions sit under the room's label, inside the visible area
  const room = rooms?.find(entry => entry.id === selectedRoom)
  const anchor = room && tool === 'select' && !busy ? {
    left: Math.max(8, Math.min(size.width - ACTIONS_WIDTH - 8, transform.x + room.labelX * BOARD_WIDTH * transform.scale - ACTIONS_WIDTH / 2)),
    top: Math.max(120, Math.min(size.height - 330, transform.y + room.labelY * boardHeight * transform.scale + 28)),
  } : null

  // The explanation goes to the bottom corner that hides fewer gaps
  const hidden = (right: boolean) => (asked?.gaps ?? []).filter(gap => {
    const x = transform.x + (gap.from.x + gap.to.x) / 2 * BOARD_WIDTH * transform.scale, y = transform.y + (gap.from.y + gap.to.y) / 2 * boardHeight * transform.scale
    return y > size.height - ANSWER_SIZE.height && (right ? x > size.width - ANSWER_SIZE.width : x < ANSWER_SIZE.width)
  }).length
  const answerSide = hidden(true) < hidden(false) ? 'right-5' : 'left-5'

  const drawing = rooms !== null && !readOnly && tool !== 'select' && !panMode && picking === 'off'
  const choosing = picking !== 'off' && !panMode && !busy
  const usable = choosing || (rooms !== null && !busy && !readOnly)

  // ---- Keyboard: the arrows move a cursor over the plan, and Enter does what a click does there

  const regions = useMemo(() => rooms?.map(entry => ({ room: entry, path: new Path2D(entry.regionPath) })) ?? [], [rooms])
  const probe = useMemo(() => document.createElement('canvas').getContext('2d'), [])
  const under = cursor && !choosing && tool === 'select' ? regions.find(({ path }) => probe?.isPointInPath(path, cursor.x * 1000, cursor.y * 1000))?.room ?? null : null
  const startCursor = () => {
    if (cursor || !usable) return
    // Where the view is, not where the plan is
    const x = (size.width / 2 - transform.x) / positive(BOARD_WIDTH * transform.scale), y = (size.height / 2 - transform.y) / positive(boardHeight * transform.scale)
    setCursor({ x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) })
  }
  const planKey = (event: ReactKeyboardEvent<SVGSVGElement>) => {
    if (!usable || event.ctrlKey || event.metaKey || event.altKey) return
    const arrow = ARROWS[event.key]
    if (!cursor) {
      // After a click with the mouse the first arrow only shows the cursor
      if (!arrow) return
      event.preventDefault()
      startCursor()
    } else if (arrow) {
      event.preventDefault()
      const step = (CURSOR_STEP * (event.shiftKey ? CURSOR_FAST : 1)) / transform.scale
      const next = { x: Math.max(0, Math.min(1, cursor.x + arrow[0] * step / BOARD_WIDTH)), y: Math.max(0, Math.min(1, cursor.y + arrow[1] * step / boardHeight)) }
      setCursor(next)
      reveal(next, covered())
      if (stroke.current && byKeyboard.current) setDraft(strokeTo(stroke.current, next))
    } else if (event.key === 'Enter' && !event.repeat) {
      event.preventDefault()
      if (choosing) onPick(cursor)
      else if (tool === 'select') {
        if (under) onSelectRoom(under.id)
        else onAsk(cursor)
      } else if (!drawing) return
      else if (stroke.current) endStroke(strokeTo(stroke.current, cursor))
      else {
        stroke.current = { tool, from: cursor, to: cursor, thicknessM }
        byKeyboard.current = true
        setDraft(stroke.current)
      }
    }
  }
  const keyboardHint = !cursor || !usable ? null
    : choosing ? t('Press Enter to use the color here.')
    : tool === 'select' ? under ? t('{room}: press Enter to select it.', { room: roomLabel(under) }) : t('No room here. Press Enter to see why.')
    : draft ? t('Move to the end and press Enter. Escape cancels.')
    : t('Move with the arrow keys and press Enter to start a line.')

  return (
    <section ref={surface} tabIndex={-1} style={{ outline: 'none' }} data-night={night} className="pointer-events-auto fixed inset-0 z-[25] bg-ground/98 text-ink lg:right-(--panel)" aria-label={t('2D floor plan workspace')} aria-busy={busy}>
      <div ref={toolbar} data-floor-plan-toolbar className="absolute inset-x-3 top-16 z-10 flex items-center gap-1 rounded-2xl border border-line bg-card/95 p-2 shadow-xl backdrop-blur lg:left-5 lg:right-5">
        {/* One row to swipe on narrow screens, so the plan keeps its space */}
        <div ref={tools} data-wheel-row="floor-plan-tools" role="group" aria-label={t('2D floor plan editor')} className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] *:shrink-0 lg:flex-wrap lg:overflow-visible">
        <strong className="mr-2 hidden px-2 text-sm lg:block">{t('2D floor plan editor')}</strong>
        {TOOLS.map(value => (
          <button key={value} type="button" aria-pressed={!panMode && tool === value} title={`${t(TOOL_LABEL[value])} (${TOOL_KEY[value].toUpperCase()})`} aria-label={t(TOOL_LABEL[value])}
            disabled={(rooms === null || readOnly) && value !== 'select'}
            onClick={() => { setPanMode(false); onTool(value) }} className={`rounded-lg border px-2.5 py-2 text-xs disabled:opacity-40 ${!panMode && tool === value ? 'border-brand bg-brand-50 text-brand' : 'border-line bg-surface'}`}>
            {value === 'select' ? <MousePointer2 size={15} /> : value === 'virtual' ? <SquareDashed size={15} /> : value === 'erase' ? <Eraser size={15} /> : <span className="flex items-center gap-1.5 font-semibold"><i aria-hidden="true" className="h-2.5 w-2.5 rounded-full" style={{ background: colors[value] }} />{t(TOOL_LABEL[value])}</span>}
          </button>
        ))}
        {tool !== 'select' && <>
          <label className="flex items-center gap-2 rounded-lg border border-line bg-surface px-2 py-1 text-xs" title={t('Correction width')}>
            <span className="whitespace-nowrap">{formatThickness(thicknessM, units)}</span>
            <input data-floor-plan-brush aria-label={t('Correction width')} className="w-20" type="range" min={0.05} max={1} step={0.05} value={thicknessM} onChange={event => onThicknessM(Number(event.target.value))} />
          </label>
          <label className="flex items-center gap-1 rounded-lg border border-line bg-surface px-2 py-2 text-xs" title={t('Snap to horizontal or vertical')}>
            <input type="checkbox" checked={snap} onChange={event => onSnap(event.target.checked)} />
            <Magnet aria-hidden="true" size={14} />
            <span className="sr-only">{t('Snap to horizontal or vertical')}</span>
          </label>
        </>}
        <button type="button" aria-pressed={panMode} title={`${t('Pan')} (Space)`} aria-label={t('Pan')} onClick={() => setPanMode(value => !value)} className={`rounded-lg border p-2 ${panMode ? 'border-brand bg-brand-50 text-brand' : 'border-line bg-surface'}`}><Hand size={15} /></button>
        <span className="mx-1 h-6 w-px bg-line" />
        <button type="button" title={t('Fit to view')} aria-label={t('Fit to view')} onClick={fit} className="rounded-lg border border-line bg-surface p-2"><Focus size={15} /></button>
        <button type="button" title={t('Zoom in')} aria-label={t('Zoom in')} onClick={() => zoomCenter(1.25)} className="rounded-lg border border-line bg-surface p-2"><ZoomIn size={15} /></button>
        <button type="button" title={t('Zoom out')} aria-label={t('Zoom out')} onClick={() => zoomCenter(1 / 1.25)} className="rounded-lg border border-line bg-surface p-2"><ZoomOut size={15} /></button>
        <button type="button" title={t('Undo')} aria-label={t('Undo')} disabled={!canUndo || busy || readOnly} onClick={onUndo} className="rounded-lg border border-line bg-surface p-2 disabled:opacity-40"><Undo2 size={15} /></button>
        <button type="button" title={t('Redo')} aria-label={t('Redo')} disabled={!canRedo || busy || readOnly} onClick={onRedo} className="rounded-lg border border-line bg-surface p-2 disabled:opacity-40"><Redo2 size={15} /></button>
        <button type="button" aria-pressed={showImage} title={t('Show reference image')} aria-label={t('Show reference image')} onClick={() => setShowImage(value => !value)} className="rounded-lg border border-line bg-surface p-2">{showImage ? <Eye size={15} /> : <EyeOff size={15} />}</button>
        <button type="button" aria-pressed={showWalls} onClick={() => onShowWalls(!showWalls)} className={`rounded-lg border px-2 py-2 text-xs ${showWalls ? 'border-brand bg-brand-50 text-brand' : 'border-line bg-surface'}`}>{t('Walls')}</button>
        <button type="button" aria-pressed={showRooms} onClick={() => setShowRooms(value => !value)} className={`rounded-lg border px-2 py-2 text-xs ${showRooms ? 'border-brand bg-brand-50 text-brand' : 'border-line bg-surface'}`}>{t('Rooms')}</button>
          <button data-floor-plan-legend type="button" aria-expanded={legendOpen} title={t('Overlay legend')} aria-label={t('Overlay legend')} onClick={() => setLegendOpen(value => !value)} className="rounded-lg border border-line bg-surface p-2"><Info size={15} /></button>
        </div>
          {/* Outside the row, which cuts off what hangs out of it */}
          {legendOpen && <div className="absolute right-0 top-full mt-2 grid w-64 grid-cols-2 gap-2 rounded-xl border border-line bg-card p-3 text-xs shadow-xl">
            <strong className="col-span-2">{t('Overlay legend')}</strong>
            <span className="flex items-center gap-2"><i className="h-3 w-3 rounded bg-red-500" />{t('Detected walls')}</span>
            <span className="flex items-center gap-2"><i className="h-3 w-3 rounded bg-lime-500" />{t('Outdoor boundaries')}</span>
            <span className="flex items-center gap-2"><i className="h-3 w-3 rounded bg-blue-500" />{t('Inferred windows')}</span>
            <span className="flex items-center gap-2"><i className="h-3 w-3 rounded bg-orange-500" />{t('Inferred doorways')}</span>
            <span className="flex items-center gap-2"><i className="h-3 w-3 rounded bg-yellow-500" />{t('Wall opening')}</span>
            <span className="flex items-center gap-2"><i className="h-3 w-3 rounded bg-green-500" />{t('Detected rooms')}</span>
            <span className="flex items-center gap-2"><i className="h-3 w-3 rounded bg-purple-500" />{t('Repaired wall gaps')}</span>
            <span className="flex items-center gap-2"><i className="h-3 w-3 rounded bg-teal-500" />{t('Virtual boundaries')}</span>
          </div>}
        <button type="button" onClick={onReturn} title={`${t('Return to 3D')} (Esc)`} aria-label={t('Return to 3D')} className="flex min-h-9 shrink-0 items-center gap-1 rounded-lg bg-brand px-3 py-2 text-xs font-semibold text-white"><X size={15} /><span className="hidden lg:inline">{t('Return to 3D')}</span></button>
      </div>
      {/* On narrow screens between the toolbar and the panel, so neither covers the plan */}
      <div ref={viewport} data-floor-plan-workspace style={{ bottom: !isWide && panelOpen ? `${sheet * 100}%` : 0 }} className={`absolute inset-x-0 top-32 touch-none overflow-hidden lg:top-16 ${panning ? 'cursor-grabbing' : panMode ? 'cursor-grab' : ''}`}
        {...handlers} onContextMenu={event => event.preventDefault()}>
        <div className="absolute overflow-hidden bg-white shadow-2xl" style={boardStyle}>
          {showImage && <img src={image} alt={t('Reference floor plan')} draggable={false} className="absolute inset-0 h-full w-full select-none" />}
          {showWalls && wallMask && !choosing && <img src={wallMask} alt="" aria-hidden="true" draggable={false} className="pointer-events-none absolute inset-0 h-full w-full select-none" />}
          <svg data-floor-plan-overlay role="application" tabIndex={usable ? 0 : -1} aria-label={t('Floor plan: move with the arrow keys, faster with Shift, and press Enter')}
            onFocus={event => { if (event.currentTarget.matches(':focus-visible')) startCursor() }} onKeyDown={planKey} onBlur={() => {
              setCursor(null)
              if (byKeyboard.current) cancelStroke()
            }} style={{ outlineOffset: -3 }} className={`absolute inset-0 h-full w-full ${choosing ? 'cursor-crosshair' : rooms === null || panMode || busy || readOnly ? 'pointer-events-none' : tool === 'select' ? 'cursor-pointer' : 'cursor-crosshair'}`} viewBox={`0 0 1000 ${boardHeight}`} preserveAspectRatio="none"
            onPointerDown={event => {
              setCursor(null)
              if (byKeyboard.current) cancelStroke()
              if (!drawing || busy || event.button !== 0 || pinch.current) return
              event.stopPropagation()
              const from = normalized(event)
              const edit: BoundaryEdit = { tool: tool as BoundaryTool, from, to: from, thicknessM }
              stroke.current = edit
              setDraft(edit)
              event.currentTarget.setPointerCapture(event.pointerId)
            }}
            onPointerMove={event => { if (stroke.current && !byKeyboard.current) setDraft(strokeTo(stroke.current, normalized(event))) }}
            onPointerUp={event => {
              if (!stroke.current || byKeyboard.current) return
              if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
              endStroke(strokeTo(stroke.current, normalized(event)))
            }}
            onPointerCancel={cancelStroke}>
            {drawing && <rect width="1000" height={boardHeight} fill="transparent" />}
            {!drawing && rooms !== null && <rect data-floor-plan-ground width="1000" height={boardHeight} fill="transparent" className="cursor-help"
              onPointerDown={event => { pressed.current = { x: event.clientX, y: event.clientY } }}
              onClick={event => {
                // A drag that ends here is no click
                const from = pressed.current
                if (tool !== 'select' || !from || Math.hypot(event.clientX - from.x, event.clientY - from.y) > 8) return
                const box = event.currentTarget.getBoundingClientRect()
                onAsk({ x: (event.clientX - box.left) / positive(box.width), y: (event.clientY - box.top) / positive(box.height) })
              }} />}
            {showRooms && !choosing && rooms?.map(room => {
              const selected = selectedRoom === room.id
              const dimmed = selectedRoom !== null && !selected
              const space = spaceOf(room), outdoor = isOutdoorSpace(space)
              return <g key={room.id}>
                {/* Region paths are written in a 1000 × 1000 space; scale them to the board's proportions */}
                <path d={room.regionPath} transform={`scale(1 ${yScale})`} onClick={() => { if (tool === 'select') onSelectRoom(room.id) }} fill={selected ? '#6366f1' : outdoor ? space === 'patio' || space === 'balcony' ? '#eab308' : '#16a34a' : '#22c55e'} fillOpacity={selected ? 0.45 : dimmed ? 0.06 : 0.25} shapeRendering="crispEdges" />
                <text pointerEvents="none" x={room.labelX * 1000} y={room.labelY * boardHeight} textAnchor="middle" dominantBaseline="middle" fontSize={selected ? 30 : 24} fontWeight="bold" fill={selected ? '#4338ca' : outdoor ? '#166534' : '#15803d'} stroke="white" strokeWidth={4} paintOrder="stroke" opacity={dimmed ? 0.25 : 1}>{room.name || t('Room {n}', { n: room.id })}</text>
              </g>
            })}
            {asked && <g data-asked-area pointerEvents="none">
              {asked.path && <path d={asked.path} transform={`scale(1 ${yScale})`} fill="#db2777" fillOpacity={0.22} shapeRendering="crispEdges" />}
              {asked.gaps.map((gap, i) => {
                const x1 = gap.from.x * BOARD_WIDTH, y1 = gap.from.y * boardHeight, x2 = gap.to.x * BOARD_WIDTH, y2 = gap.to.y * boardHeight
                // At least this large on the screen: a gap can be a few pixels wide
                const radius = Math.max(16 / transform.scale, Math.hypot(x2 - x1, y2 - y1) / 2 + 6 / transform.scale)
                const x = (x1 + x2) / 2, y = (y1 + y2) / 2
                return <g key={i} data-gap-marker={i + 1}>
                  <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="white" strokeWidth={8 / transform.scale} strokeLinecap="round" />
                  <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#db2777" strokeWidth={4 / transform.scale} strokeLinecap="round" />
                  <circle cx={x} cy={y} r={radius} fill="none" stroke="white" strokeWidth={5 / transform.scale} />
                  <circle cx={x} cy={y} r={radius} fill="none" stroke="#db2777" strokeWidth={2.5 / transform.scale} />
                  <circle cx={x + radius * 0.71} cy={y - radius * 0.71} r={10 / transform.scale} fill="#db2777" stroke="white" strokeWidth={1.5 / transform.scale} />
                  <text x={x + radius * 0.71} y={y - radius * 0.71} textAnchor="middle" dominantBaseline="central" fontSize={12 / transform.scale} fontWeight="bold" fill="white">{i + 1}</text>
                </g>
              })}
              <circle data-asked-point cx={asked.point.x * BOARD_WIDTH} cy={asked.point.y * boardHeight} r={5 / transform.scale} fill="#db2777" stroke="white" strokeWidth={2 / transform.scale} />
            </g>}
            {focus && !focus.plain && <rect data-focus-marker pointerEvents="none" x={focus.area.x * BOARD_WIDTH} y={focus.area.y * boardHeight} width={focus.area.width * BOARD_WIDTH} height={focus.area.height * boardHeight} rx={6 / transform.scale} fill="none" stroke="#d97706" strokeWidth={3 / transform.scale} strokeDasharray={`${8 / transform.scale} ${5 / transform.scale}`} />}
            {cursor && usable && <g data-plan-cursor={`${cursor.x.toFixed(4)} ${cursor.y.toFixed(4)}`} pointerEvents="none" transform={`translate(${cursor.x * BOARD_WIDTH} ${cursor.y * boardHeight}) scale(${1 / transform.scale})`}>
              {['white', '#4f46e5'].map((color, i) => <path key={color} d="M-16 0H-5M5 0H16M0 -16V-5M0 5V16" stroke={color} strokeWidth={i ? 2 : 5} strokeLinecap="round" />)}
              <circle r={5} fill="none" stroke="#4f46e5" strokeWidth={1.5} />
            </g>}
            {/* Over the rooms: a click on one of them picks its color as well */}
            {choosing && <rect data-pick-area width="1000" height={boardHeight} fill="transparent" className="cursor-crosshair"
              onPointerDown={event => { pressed.current = { x: event.clientX, y: event.clientY } }}
              onClick={event => {
                // A drag that ends here is no click
                const from = pressed.current
                if (!from || Math.hypot(event.clientX - from.x, event.clientY - from.y) > 8) return
                const box = event.currentTarget.getBoundingClientRect()
                onPick({ x: (event.clientX - box.left) / positive(box.width), y: (event.clientY - box.top) / positive(box.height) })
              }} />}
            {draft && <line pointerEvents="none" x1={draft.from.x * 1000} y1={draft.from.y * boardHeight} x2={draft.to.x * 1000} y2={draft.to.y * boardHeight} stroke={colors[draft.tool]} strokeWidth={Math.max(2, draft.thicknessM / positive(plan.width) * 1000)} strokeLinecap="round" strokeOpacity={0.85} strokeDasharray={draft.tool === 'erase' ? '8 4' : undefined} />}
          </svg>
        </div>
        {busy && <div role="status" className="absolute left-1/2 top-24 flex -translate-x-1/2 items-center gap-3 rounded-full bg-card/95 py-1 pl-4 pr-1 text-xs font-semibold text-ink shadow">
          {t('Detecting rooms…')}
          <button type="button" data-workspace-cancel onClick={onCancel} className="min-h-9 rounded-full border border-line px-3">{t('Cancel')}</button>
        </div>}
        {picking !== 'off' && <p role="status" data-pick-hint={picking} className="pointer-events-none absolute bottom-14 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full bg-brand px-4 py-2 text-xs font-semibold text-white shadow">
          <Pipette size={14} className="shrink-0" />{picking === 'background' ? t('That is the background color. Click inside a wall.') : t('Click a wall to use its color.')}
        </p>}
        {rooms === null && !busy && picking === 'off' && <p className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-xl bg-card/95 px-4 py-3 text-sm text-ink-2 shadow">{t('Run Detect rooms in the side panel to start correcting walls, doors and windows.')}</p>}
        {tool === 'outdoor' && <p className="pointer-events-none absolute bottom-14 left-1/2 -translate-x-1/2 rounded-full bg-lime-100/95 px-4 py-2 text-xs text-lime-950 shadow">{t('Trace a closed outdoor boundary. The enclosed region defaults to a roofless patio; select it to change it to garden or lawn.')}</p>}
        <p role="status" data-keyboard-hint={keyboardHint ? '' : undefined} className={`pointer-events-none absolute bottom-4 left-1/2 w-max max-w-[92%] -translate-x-1/2 rounded-2xl px-4 py-2 text-center text-xs shadow ${keyboardHint ? 'bg-brand font-semibold text-white' : 'bg-card/90 text-ink-2 pointer-coarse:hidden'}`}>
          {keyboardHint ?? t('Wheel or pinch to zoom · drag with the hand tool, middle button or Space to pan')}
        </p>
      </div>
      {asked && <div className={`absolute bottom-16 ${answerSide} z-[5] hidden max-h-[60%] w-72 overflow-y-auto rounded-xl border border-line bg-card p-3 shadow-xl lg:block`}>{asked.card}</div>}
      {/* On narrow screens the side panel lies over the plan and has the same actions */}
      {actions && anchor && <div data-room-popover className="absolute z-[5] hidden rounded-xl border border-line bg-card p-3 shadow-xl lg:block" style={{ width: ACTIONS_WIDTH, left: anchor.left, top: anchor.top + 64 }}>{actions}</div>}
    </section>
  )
}
