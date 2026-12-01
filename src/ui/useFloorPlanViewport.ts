import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'
import { fitFloorPlan, positive, zoomFloorPlanAt, type Point2, type ViewportTransform } from '@/model/floorPlanCoordinates'

/** Width of the board the image is drawn on, before the viewport transform; its height follows the image's proportions */
export const BOARD_WIDTH = 1000
/** Drags shorter than this stay clicks or taps */
const PAN_PX = { mouse: 4, touch: 8 }

export const isField = (target: EventTarget | null) => {
  const node = target as HTMLElement | null
  return Boolean(node && (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA' || node.tagName === 'SELECT' || node.isContentEditable))
}

/** Pointer position in normalized image coordinates, from the rendered bounds of an element that covers the board */
export function normalizedPoint(event: PointerEvent<Element>, board: Element): Point2 {
  const box = board.getBoundingClientRect()
  return {
    x: Math.max(0, Math.min(1, (event.clientX - box.left) / positive(box.width))),
    y: Math.max(0, Math.min(1, (event.clientY - box.top) / positive(box.height))),
  }
}

interface Options {
  aspect: number
  /** Refits when the image changes */
  image: unknown
  /** Who pans with a plain primary drag: nobody (the tool draws), one finger, or the mouse too */
  dragPan: 'none' | 'touch' | 'all'
  /** A second finger landed: drop whatever the first one started */
  onPinch: () => void
}

/**
 * Pan, zoom and pinch of the 2D floor plan surfaces (corrections and scale). It only changes a ViewportTransform; points
 * stay normalized to the image. Wheel zooms at the pointer, Space or the hand tool pans, so do the middle and right buttons.
 */
export function useFloorPlanViewport({ aspect, image, dragPan, onPinch }: Options) {
  const viewport = useRef<HTMLDivElement>(null)
  /** For what lies over the top of the viewport, if anything: the plan is fitted and shown below it. Its size may change without a new fit. */
  const cover = useRef<HTMLDivElement>(null)
  const [transform, setTransform] = useState<ViewportTransform>({ x: 0, y: 0, scale: 1 })
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [panMode, setPanMode] = useState(false)
  const [panning, setPanning] = useState<{ x: number; y: number; origin: ViewportTransform } | null>(null)
  /** Touch pointers on the viewport and the pinch that two of them started */
  const touches = useRef(new Map<number, Point2>())
  const pinch = useRef<{ distance: number; mid: Point2; origin: ViewportTransform } | null>(null)
  /** A press that becomes a pan once it moves, else it stays a click or tap */
  const pending = useRef<{ id: number; x: number; y: number; slop: number; origin: ViewportTransform } | null>(null)
  const boardHeight = BOARD_WIDTH / positive(aspect)
  const lastSize = useRef({ width: 0, height: 0 })

  /** How much of the viewport's top is covered (px) */
  const covered = useCallback(() => Math.max(0, (cover.current?.getBoundingClientRect().bottom ?? 0) - (viewport.current?.getBoundingClientRect().top ?? 0)), [])

  const fit = useCallback(() => {
    const node = viewport.current
    if (!node) return
    const box = node.getBoundingClientRect(), top = covered()
    lastSize.current = { width: box.width, height: box.height }
    setSize(lastSize.current)
    const fitted = fitFloorPlan({ width: box.width, height: box.height - top }, { width: BOARD_WIDTH, height: boardHeight }, 36)
    setTransform({ ...fitted, y: fitted.y + top })
  }, [boardHeight, covered])

  useEffect(() => {
    const node = viewport.current
    if (!node) return
    // Observing reports the current size once: fitting then would undo a view that was just set (showArea)
    const observer = new ResizeObserver(() => {
      const box = node.getBoundingClientRect()
      if (box.width !== lastSize.current.width || box.height !== lastSize.current.height) fit()
    })
    observer.observe(node)
    fit()
    return () => observer.disconnect()
  }, [fit, image])

  /** Centers a part of the image and zooms in on it, with some of its surroundings */
  const showArea = useCallback((area: { x: number; y: number; width: number; height: number }) => {
    const node = viewport.current
    if (!node) return
    const box = node.getBoundingClientRect(), top = covered()
    // At least a narrow strip, so the size never turns negative
    const height = Math.max(80, box.height - top)
    const scale = Math.max(0.05, Math.min(4, (box.width * 0.5) / positive(area.width * BOARD_WIDTH), (height * 0.5) / positive(area.height * boardHeight)))
    setTransform({
      x: box.width / 2 - (area.x + area.width / 2) * BOARD_WIDTH * scale,
      y: top + height / 2 - (area.y + area.height / 2) * boardHeight * scale,
      scale,
    })
  }, [boardHeight, covered])

  /** Moves the view only as far as needed to show a point (normalized), away from its edges and from what covers its top (px) */
  const reveal = useCallback((point: Point2) => {
    const node = viewport.current
    if (!node) return
    const top = covered()
    setTransform(previous => {
      const x = previous.x + point.x * BOARD_WIDTH * previous.scale, y = previous.y + point.y * boardHeight * previous.scale
      const margin = Math.min(60, node.clientWidth / 4, node.clientHeight / 4)
      const dx = Math.max(0, margin - x) - Math.max(0, x - (node.clientWidth - margin)), dy = Math.max(0, top + margin - y) - Math.max(0, y - (node.clientHeight - margin))
      return dx || dy ? { ...previous, x: previous.x + dx, y: previous.y + dy } : previous
    })
  }, [boardHeight, covered])

  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      // Typing in a field (a room name with spaces, a length) keeps its normal keys
      if (event.code !== 'Space' || isField(event.target)) return
      event.preventDefault()
      if (!event.repeat) setPanMode(true)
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
  }, [])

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

  const pinchState = () => {
    const [a, b] = [...touches.current.values()]
    return { distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }
  }

  // Capture phase: a second finger must win over a stroke the first finger started on the overlay.
  const touchDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'touch') return
    touches.current.set(event.pointerId, local(event.clientX, event.clientY))
    if (touches.current.size === 2) {
      onPinch()
      pending.current = null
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
    const touch = event.pointerType === 'touch'
    if (!panMode && event.button === 0 && (dragPan === 'all' || (dragPan === 'touch' && touch))) {
      pending.current = { id: event.pointerId, x: event.clientX, y: event.clientY, slop: touch ? PAN_PX.touch : PAN_PX.mouse, origin: transform }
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
    const press = pending.current
    if (press && press.id === event.pointerId && !panning && Math.hypot(event.clientX - press.x, event.clientY - press.y) > press.slop) {
      setPanning({ x: press.x, y: press.y, origin: press.origin })
      pending.current = null
      event.currentTarget.setPointerCapture(event.pointerId)
      return
    }
    if (!panning) return
    setTransform({ ...panning.origin, x: panning.origin.x + event.clientX - panning.x, y: panning.origin.y + event.clientY - panning.y })
  }

  const endPan = (event: PointerEvent<HTMLDivElement>) => {
    if (pending.current?.id === event.pointerId) pending.current = null
    if (!panning) return
    setPanning(null)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  const zoomCenter = (factor: number) => {
    const node = viewport.current
    if (node) setTransform(previous => zoomFloorPlanAt(previous, { x: node.clientWidth / 2, y: node.clientHeight / 2 }, previous.scale * factor))
  }

  return {
    viewport,
    transform,
    size,
    boardHeight,
    panMode,
    setPanMode,
    panning: panning !== null,
    pinch,
    fit,
    zoomCenter,
    cover,
    showArea,
    reveal,
    /** Style of the board element: the image's proportions under the viewport transform */
    boardStyle: { width: BOARD_WIDTH, height: boardHeight, transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})`, transformOrigin: 'top left' },
    handlers: {
      onPointerDownCapture: touchDown,
      onPointerMoveCapture: touchMove,
      onPointerUpCapture: touchUp,
      onPointerCancelCapture: touchUp,
      onPointerDown: beginPan,
      onPointerMove: movePan,
      onPointerUp: endPan,
      onPointerCancel: endPan,
    },
  }
}
