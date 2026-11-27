import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'
import { Eraser, Eye, EyeOff, Focus, Hand, Info, Magnet, MousePointer2, RotateCcw, SquareDashed, X, ZoomIn, ZoomOut } from 'lucide-react'
import { msg, t } from '@/i18n'
import { fitFloorPlan, positive, zoomFloorPlanAt, type Point2, type ViewportTransform } from '@/model/floorPlanCoordinates'
import type { BoundaryEdit, BoundaryTool, DetectedRoom } from '@/model/floorPlanDetection'
import type { ReferencePlan } from '@/model/referencePlan'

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
  busy?: boolean
  onTool: (tool: Tool) => void
  onThicknessM: (value: number) => void
  onSnap: (value: boolean) => void
  onShowWalls: (show: boolean) => void
  onSelectRoom: (id: number) => void
  onBoundary: (edit: BoundaryEdit) => void
  onUndo: () => void
  onReturn: () => void
}

const BOARD_WIDTH = 1000
/** Touch drags shorter than this stay taps (room selection) */
const TOUCH_PAN_PX = 8

const isField = (target: EventTarget | null) => {
  const node = target as HTMLElement | null
  return Boolean(node && (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA' || node.tagName === 'SELECT' || node.isContentEditable))
}

export function FloorPlanWorkspace({ plan, image, wallMask, rooms, selectedRoom, tool, thicknessM, snap, showWalls, canUndo, busy = false, onTool, onThicknessM, onSnap, onShowWalls, onSelectRoom, onBoundary, onUndo, onReturn }: Props) {
  const viewport = useRef<HTMLDivElement>(null)
  const [transform, setTransform] = useState<ViewportTransform>({ x: 0, y: 0, scale: 1 })
  const [showImage, setShowImage] = useState(true)
  const [showRooms, setShowRooms] = useState(true)
  const [legendOpen, setLegendOpen] = useState(false)
  const [panMode, setPanMode] = useState(false)
  const [panning, setPanning] = useState<{ x: number; y: number; origin: ViewportTransform } | null>(null)
  const [draft, setDraft] = useState<BoundaryEdit | null>(null)
  const stroke = useRef<BoundaryEdit | null>(null)
  /** Touch pointers on the viewport and the pinch that two of them started */
  const touches = useRef(new Map<number, Point2>())
  const pinch = useRef<{ distance: number; mid: Point2; origin: ViewportTransform } | null>(null)
  /** A one-finger touch in select mode: becomes a pan once it moves, else it stays a tap */
  const touchPan = useRef<{ id: number; x: number; y: number; origin: ViewportTransform } | null>(null)
  // The overlay uses the image's own proportions, so room labels and strokes are not stretched on wide or tall plans.
  const boardHeight = BOARD_WIDTH / positive(plan.aspect)
  const board = { width: BOARD_WIDTH, height: boardHeight }
  const yScale = boardHeight / 1000

  // View transforms affect presentation only. All edits remain normalized to
  // the source image so fitting, panning and zooming cannot change generation.
  const fit = useCallback(() => {
    const node = viewport.current
    if (node) setTransform(fitFloorPlan(node.getBoundingClientRect(), { width: BOARD_WIDTH, height: boardHeight }, 36))
  }, [boardHeight])

  useEffect(() => {
    const node = viewport.current
    if (!node) return
    const observer = new ResizeObserver(fit)
    observer.observe(node)
    fit()
    return () => observer.disconnect()
  }, [fit, plan.image])

  const cancelStroke = useCallback(() => {
    stroke.current = null
    setDraft(null)
  }, [])

  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      // Typing in the side panel (a room name with spaces, a number field) keeps its normal keys
      if (isField(event.target)) return
      const mod = event.ctrlKey || event.metaKey
      if (event.code === 'Space') {
        event.preventDefault()
        if (!event.repeat) setPanMode(true)
      } else if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (!event.shiftKey) onUndo()
      } else if (event.key === 'Escape') {
        // Esc first drops a stroke in progress, then leaves the workspace
        if (stroke.current) cancelStroke()
        else onReturn()
      } else if (!mod && !event.altKey && rooms !== null) {
        const next = TOOLS.find(value => TOOL_KEY[value] === event.key.toLowerCase())
        if (next) {
          setPanMode(false)
          onTool(next)
        }
      }
    }
    const up = (event: KeyboardEvent) => {
      if (event.code === 'Space') setPanMode(false)
    }
    const blur = () => setPanMode(false)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
    }
  }, [onReturn, onUndo, onTool, cancelStroke, rooms])

  const local = useCallback((clientX: number, clientY: number): Point2 => {
    const box = viewport.current!.getBoundingClientRect()
    return { x: clientX - box.left, y: clientY - box.top }
  }, [])

  // React registers wheel listeners as passive, where preventDefault is ignored and the page itself zooms.
  useEffect(() => {
    const node = viewport.current
    if (!node) return
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const point = local(event.clientX, event.clientY)
      // Trackpad pinch arrives as ctrl + wheel with small deltas: zoom a little faster
      const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0015))
      setTransform(previous => zoomFloorPlanAt(previous, point, previous.scale * factor))
    }
    node.addEventListener('wheel', wheel, { passive: false })
    return () => node.removeEventListener('wheel', wheel)
  }, [local])

  const normalized = (event: PointerEvent<SVGSVGElement>): Point2 => {
    // The SVG is stretched to the board with preserveAspectRatio="none", so
    // its rendered bounds are the authoritative image coordinate frame.
    const box = event.currentTarget.getBoundingClientRect()
    return {
      x: Math.max(0, Math.min(1, (event.clientX - box.left) / positive(box.width))),
      y: Math.max(0, Math.min(1, (event.clientY - box.top) / positive(box.height))),
    }
  }

  const finish = (edit: BoundaryEdit, event: PointerEvent<SVGSVGElement>): BoundaryEdit => {
    const to = normalized(event)
    const box = event.currentTarget.getBoundingClientRect()
    if (snap) {
      if (Math.abs((to.x - edit.from.x) * box.width) >= Math.abs((to.y - edit.from.y) * box.height)) to.y = edit.from.y
      else to.x = edit.from.x
    }
    return { ...edit, to }
  }

  const pinchState = () => {
    const [a, b] = [...touches.current.values()]
    return { distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }
  }

  // Capture phase: a second finger must win over a stroke the first finger started on the overlay.
  const touchDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'touch') return
    touches.current.set(event.pointerId, local(event.clientX, event.clientY))
    if (touches.current.size === 2) {
      cancelStroke()
      touchPan.current = null
      setPanning(null)
      pinch.current = { ...pinchState(), origin: transform }
      event.stopPropagation()
    }
  }

  const touchMove = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'touch' || !touches.current.has(event.pointerId)) return
    touches.current.set(event.pointerId, local(event.clientX, event.clientY))
    const start = pinch.current
    if (start && touches.current.size >= 2) {
      const now = pinchState()
      const zoomed = zoomFloorPlanAt(start.origin, start.mid, start.origin.scale * now.distance / start.distance)
      setTransform({ ...zoomed, x: zoomed.x + now.mid.x - start.mid.x, y: zoomed.y + now.mid.y - start.mid.y })
      event.stopPropagation()
    }
  }

  const touchUp = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'touch') return
    touches.current.delete(event.pointerId)
    if (touches.current.size < 2) pinch.current = null
  }

  const beginPan = (event: PointerEvent<HTMLDivElement>) => {
    if (pinch.current) return
    if (event.pointerType === 'touch' && !panMode && tool === 'select') {
      touchPan.current = { id: event.pointerId, x: event.clientX, y: event.clientY, origin: transform }
      return
    }
    if (!(panMode || event.button === 1 || event.button === 2)) return
    event.preventDefault()
    event.stopPropagation()
    setPanning({ x: event.clientX, y: event.clientY, origin: transform })
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const movePan = (event: PointerEvent<HTMLDivElement>) => {
    if (pinch.current) return
    const pending = touchPan.current
    if (pending && pending.id === event.pointerId && !panning && Math.hypot(event.clientX - pending.x, event.clientY - pending.y) > TOUCH_PAN_PX) {
      setPanning({ x: pending.x, y: pending.y, origin: pending.origin })
      touchPan.current = null
      event.currentTarget.setPointerCapture(event.pointerId)
      return
    }
    if (!panning) return
    setTransform({ ...panning.origin, x: panning.origin.x + event.clientX - panning.x, y: panning.origin.y + event.clientY - panning.y })
  }

  const endPan = (event: PointerEvent<HTMLDivElement>) => {
    if (touchPan.current?.id === event.pointerId) touchPan.current = null
    if (!panning) return
    setPanning(null)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  const zoomCenter = (factor: number) => {
    const node = viewport.current
    if (node) setTransform(previous => zoomFloorPlanAt(previous, { x: node.clientWidth / 2, y: node.clientHeight / 2 }, previous.scale * factor))
  }

  const drawing = rooms !== null && tool !== 'select' && !panMode

  return (
    <section className="pointer-events-auto fixed inset-0 z-[25] bg-ground/98 lg:right-(--panel)" aria-label={t('2D floor plan workspace')} aria-busy={busy}>
      <div className="absolute inset-x-3 top-16 z-10 flex flex-wrap items-center gap-1 rounded-2xl border border-line bg-card/95 p-2 shadow-xl backdrop-blur lg:left-5 lg:right-5">
        <strong className="mr-2 px-2 text-sm">{t('2D floor plan editor')}</strong>
        {TOOLS.map(value => (
          <button key={value} type="button" aria-pressed={!panMode && tool === value} title={`${t(TOOL_LABEL[value])} (${TOOL_KEY[value].toUpperCase()})`} aria-label={t(TOOL_LABEL[value])}
            disabled={rooms === null && value !== 'select'}
            onClick={() => { setPanMode(false); onTool(value) }} className={`rounded-lg border px-2.5 py-2 text-xs disabled:opacity-40 ${!panMode && tool === value ? 'border-brand bg-brand-50 text-brand' : 'border-line bg-surface'}`}>
            {value === 'select' ? <MousePointer2 size={15} /> : value === 'virtual' ? <SquareDashed size={15} /> : value === 'erase' ? <Eraser size={15} /> : <span className="flex items-center gap-1.5 font-semibold"><i aria-hidden="true" className="h-2.5 w-2.5 rounded-full" style={{ background: colors[value] }} />{t(TOOL_LABEL[value])}</span>}
          </button>
        ))}
        {tool !== 'select' && <>
          <label className="flex items-center gap-2 rounded-lg border border-line bg-surface px-2 py-1 text-xs" title={t('Correction width')}>
            <span className="whitespace-nowrap">{(thicknessM * 100).toFixed(0)} cm</span>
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
        <button type="button" title={t('Undo')} aria-label={t('Undo')} disabled={!canUndo || busy} onClick={onUndo} className="rounded-lg border border-line bg-surface p-2 disabled:opacity-40"><RotateCcw size={15} /></button>
        <button type="button" aria-pressed={showImage} title={t('Show reference image')} aria-label={t('Show reference image')} onClick={() => setShowImage(value => !value)} className="rounded-lg border border-line bg-surface p-2">{showImage ? <Eye size={15} /> : <EyeOff size={15} />}</button>
        <button type="button" aria-pressed={showWalls} onClick={() => onShowWalls(!showWalls)} className={`rounded-lg border px-2 py-2 text-xs ${showWalls ? 'border-brand bg-brand-50 text-brand' : 'border-line bg-surface'}`}>{t('Walls')}</button>
        <button type="button" aria-pressed={showRooms} onClick={() => setShowRooms(value => !value)} className={`rounded-lg border px-2 py-2 text-xs ${showRooms ? 'border-brand bg-brand-50 text-brand' : 'border-line bg-surface'}`}>{t('Rooms')}</button>
        <div className="relative">
          <button data-floor-plan-legend type="button" aria-expanded={legendOpen} title={t('Overlay legend')} aria-label={t('Overlay legend')} onClick={() => setLegendOpen(value => !value)} className="rounded-lg border border-line bg-surface p-2"><Info size={15} /></button>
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
        </div>
        <button type="button" onClick={onReturn} title={`${t('Return to 3D')} (Esc)`} className="ml-auto flex items-center gap-1 rounded-lg bg-brand px-3 py-2 text-xs font-semibold text-white"><X size={15} />{t('Return to 3D')}</button>
      </div>
      <div ref={viewport} data-floor-plan-workspace className={`absolute inset-x-0 bottom-0 top-16 touch-none overflow-hidden pt-14 ${panning ? 'cursor-grabbing' : panMode ? 'cursor-grab' : ''}`}
        onPointerDownCapture={touchDown} onPointerMoveCapture={touchMove} onPointerUpCapture={touchUp} onPointerCancelCapture={touchUp}
        onPointerDown={beginPan} onPointerMove={movePan} onPointerUp={endPan} onPointerCancel={endPan} onContextMenu={event => event.preventDefault()}>
        <div className="absolute overflow-hidden bg-white shadow-2xl" style={{ width: board.width, height: board.height, transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})`, transformOrigin: 'top left' }}>
          {showImage && <img src={image} alt={t('Reference floor plan')} draggable={false} className="absolute inset-0 h-full w-full select-none" />}
          {showWalls && wallMask && <img src={wallMask} alt="" aria-hidden="true" draggable={false} className="pointer-events-none absolute inset-0 h-full w-full select-none" />}
          <svg data-floor-plan-overlay className={`absolute inset-0 h-full w-full ${rooms === null || panMode || busy ? 'pointer-events-none' : tool === 'select' ? 'cursor-pointer' : 'cursor-crosshair'}`} viewBox={`0 0 1000 ${boardHeight}`} preserveAspectRatio="none"
            onPointerDown={event => {
              if (!drawing || busy || event.button !== 0 || pinch.current) return
              event.stopPropagation()
              const from = normalized(event)
              const edit: BoundaryEdit = { tool: tool as BoundaryTool, from, to: from, thicknessM }
              stroke.current = edit
              setDraft(edit)
              event.currentTarget.setPointerCapture(event.pointerId)
            }}
            onPointerMove={event => { if (stroke.current) setDraft(finish(stroke.current, event)) }}
            onPointerUp={event => {
              if (!stroke.current) return
              const edit = finish(stroke.current, event)
              cancelStroke()
              if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
              // A click without a drag is not a boundary: it would add a dot that changes detection unexpectedly
              const box = event.currentTarget.getBoundingClientRect()
              if (Math.hypot((edit.to.x - edit.from.x) * box.width, (edit.to.y - edit.from.y) * box.height) < 3) return
              onBoundary(edit)
            }}
            onPointerCancel={cancelStroke}>
            {drawing && <rect width="1000" height={boardHeight} fill="transparent" />}
            {showRooms && rooms?.map(room => {
              const selected = selectedRoom === room.id
              const dimmed = selectedRoom !== null && !selected
              const outdoor = room.spaceType && room.spaceType !== 'indoor'
              return <g key={room.id}>
                {/* Region paths are written in a 1000 × 1000 space; scale them to the board's proportions */}
                <path d={room.regionPath} transform={`scale(1 ${yScale})`} onClick={() => { if (tool === 'select') onSelectRoom(room.id) }} fill={selected ? '#6366f1' : outdoor ? room.spaceType === 'patio' ? '#eab308' : '#16a34a' : '#22c55e'} fillOpacity={selected ? 0.45 : dimmed ? 0.06 : 0.25} shapeRendering="crispEdges" />
                <text pointerEvents="none" x={room.labelX * 1000} y={room.labelY * boardHeight} textAnchor="middle" dominantBaseline="middle" fontSize={selected ? 30 : 24} fontWeight="bold" fill={selected ? '#4338ca' : outdoor ? '#166534' : '#15803d'} stroke="white" strokeWidth={4} paintOrder="stroke" opacity={dimmed ? 0.25 : 1}>{room.name || t('Room {n}', { n: room.id })}</text>
              </g>
            })}
            {draft && <line pointerEvents="none" x1={draft.from.x * 1000} y1={draft.from.y * boardHeight} x2={draft.to.x * 1000} y2={draft.to.y * boardHeight} stroke={colors[draft.tool]} strokeWidth={Math.max(2, draft.thicknessM / positive(plan.width) * 1000)} strokeLinecap="round" strokeOpacity={0.85} strokeDasharray={draft.tool === 'erase' ? '8 4' : undefined} />}
          </svg>
        </div>
        {busy && <p role="status" className="pointer-events-none absolute left-1/2 top-20 -translate-x-1/2 rounded-full bg-card/95 px-4 py-2 text-xs font-semibold text-ink shadow">{t('Detecting rooms…')}</p>}
        {rooms === null && !busy && <p className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-xl bg-card/95 px-4 py-3 text-sm text-ink-2 shadow">{t('Run Detect rooms in the side panel to start correcting walls, doors and windows.')}</p>}
        {tool === 'outdoor' && <p className="pointer-events-none absolute bottom-14 left-1/2 -translate-x-1/2 rounded-full bg-lime-100/95 px-4 py-2 text-xs text-lime-950 shadow">{t('Trace a closed outdoor boundary. The enclosed region defaults to a roofless patio; select it to change it to garden or lawn.')}</p>}
        <p className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-card/90 px-4 py-2 text-xs text-ink-2 shadow">{t('Wheel or pinch to zoom · drag with the hand tool, middle button or Space to pan')}</p>
      </div>
    </section>
  )
}
