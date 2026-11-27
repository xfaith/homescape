import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Focus, Maximize2, Minus, Plus, X } from 'lucide-react'
import { msg, t, tn } from '@/i18n'
import { detectFloorPlan, DETECTION_PRESETS, inferredSpaceType, mergeDetectedRooms, type BoundaryEdit, type BoundaryTool, type DetectedSpaceType, type DetectionOptions, type DetectionPreset, type DetectedRoom } from '@/model/floorPlanDetection'
import { useReferencePlan, type ReferencePlan } from '@/model/referencePlan'
import { buildFloorPlanImport, countOpeningCandidates, readOpeningMask, type FloorPlanImport, type OpeningCandidateCounts, type OpeningDiagnosticReason } from '@/model/floorPlanImport'
import { activeLevel, useLayout } from '@/model/layoutStore'
import { wallRuns } from '@/model/geometry'
import { positive, worldToImage } from '@/model/floorPlanCoordinates'
import { FloorPlanWorkspace } from './FloorPlanWorkspace'
import { createFloorPlanEditorSession, rescaleDetectedRooms, useFloorPlanEditor, type CorrectionSnapshot } from '@/model/floorPlanEditor'
import { useView } from '@/scene/camera'
import { kick, markShadows } from '@/scene/frame'
import { updateGeneratedDoor, validateFloorPlanImport } from '@/model/floorPlanReview'
import { FloorPlanReadiness, GeneratedDoorEditor } from './GeneratedFloorPlanReview'

const PRESET_LABEL: Record<DetectionPreset, string> = {
  detailed: msg('Detailed black and white'),
  simple: msg('Simple architectural'),
  colored: msg('Colored architectural'),
  blueprint: msg('Architectural blueprint'),
  hatched: msg('Hatched architectural blueprint'),
  furnished: msg('Photorealistic furnished'),
}

const OPENING_REASON: Record<Exclude<OpeningDiagnosticReason, 'accepted'>, string> = {
  'invalid-shape': msg('Shape is too short, too thick, or outside the supported size range.'),
  'strict-filter': msg('Strict validation marked the shape as ambiguous.'),
  'no-wall': msg('No compatible generated wall was close enough to this candidate.'),
  overlap: msg('It overlaps another accepted opening on the same wall.'),
  blocked: msg('The wall matched, but native clearance or door-swing checks failed.'),
}

const SPACE_LABEL: Record<DetectedSpaceType, string> = {
  indoor: msg('Room'),
  patio: msg('Patio'),
  garden: msg('Garden'),
  lawn: msg('Lawn'),
}

const OPENING_KIND_LABEL: Record<NonNullable<FloorPlanImport['openingDiagnostics']>[number]['kind'], string> = {
  door: msg('Door'),
  window: msg('Window'),
  'wall-opening': msg('Wall opening'),
}

type PreviewLayer = 'reference' | 'corrected' | 'generated' | 'compare'

const PREVIEW_LAYER_LABEL: Record<PreviewLayer, string> = {
  reference: msg('Reference'),
  corrected: msg('Corrected detection'),
  generated: msg('Generated geometry'),
  compare: msg('Compare'),
}

interface Props {
  sessionKey: string
  plan: ReferencePlan
  onClose: () => void
}

function GeneratedGeometrySvg({ plan, preview, className, selectedItemId, onSelectItem, comparison = false }: { plan: ReferencePlan; preview: FloorPlanImport; className?: string; selectedItemId?: string | null; onSelectItem?: (id: string) => void; comparison?: boolean }) {
  const previewHeight = 1000 / positive(plan.aspect)
  const uv = (x: number, z: number) => { const p = worldToImage(plan, { x, z }); return [p.x * 1000, p.y * previewHeight] }
  return <svg data-generated-geometry viewBox={`0 0 1000 ${previewHeight}`} className={className} aria-label={t('Generated room geometry preview')}>
    {preview.rooms.flatMap(room => [room, ...(room.parts ?? [])].map((part, index) => {
      const corners = [uv(part.x, part.z), uv(part.x + part.w, part.z), uv(part.x + part.w, part.z + part.d), uv(part.x, part.z + part.d)]
      return <polygon key={`${room.id}:${index}`} points={corners.map(point => point.join(',')).join(' ')} fill={room.type === 'garden' ? room.floor === 'paving' ? '#e5d3a3' : '#86c96f' : '#a7dfbf'} fillOpacity={comparison ? .58 : 1} />
    }))}
    {preview.rooms.flatMap(room => wallRuns(room, preview.rooms).map((run, index) => {
      const from = run.horizontal ? uv(run.a0, run.line) : uv(run.line, run.a0)
      const to = run.horizontal ? uv(run.a1, run.line) : uv(run.line, run.a1)
      return <line key={`${room.id}:wall:${index}`} x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} stroke="#15803d" strokeWidth="2" />
    }))}
    {preview.rooms.flatMap(room => wallRuns(room, preview.rooms, 'open', true).filter(run => run.neighbor).map((run, index) => {
      const from = run.horizontal ? uv(run.a0, run.line) : uv(run.line, run.a0)
      const to = run.horizontal ? uv(run.a1, run.line) : uv(run.line, run.a1)
      return <line key={`${room.id}:virtual:${index}`} x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} stroke="#0d9488" strokeWidth="3" strokeDasharray="8 5" />
    }))}
    {preview.items.map(item => {
      const width = item.kind === 'window' ? (item.len ?? 1.2) : (item.len ?? 1)
      const cx = item.x - Math.sin(item.rot) * .21, cz = item.z - Math.cos(item.rot) * .21
      const from = uv(cx - Math.cos(item.rot) * width / 2, cz + Math.sin(item.rot) * width / 2)
      const to = uv(cx + Math.cos(item.rot) * width / 2, cz - Math.sin(item.rot) * width / 2)
      if (item.kind !== 'door' || item.variant === 'opening' || item.variant === 'sliding') {
        const line = <line x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} stroke={item.variant === 'opening' ? '#eab308' : item.variant === 'sliding' ? '#0ea5e9' : item.kind === 'door' ? '#f97316' : '#3b82f6'} strokeWidth={selectedItemId === item.id ? 10 : 5} strokeDasharray={item.variant === 'sliding' ? '14 4' : undefined} />
        if (item.kind !== 'door') return <g key={item.id}>{line}</g>
        return <g key={item.id} data-generated-door={item.id} role="button" tabIndex={0} className="cursor-pointer" onClick={() => onSelectItem?.(item.id)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') onSelectItem?.(item.id) }}>
          <title>{t('Select generated door')}</title>
          {line}
        </g>
      }
      const hinge = item.hinge === 'right' ? to : from
      const sign = item.swing === 'out' ? -1 : 1
      const leafEnd = uv(
        (item.hinge === 'right' ? cx + Math.cos(item.rot) * width / 2 : cx - Math.cos(item.rot) * width / 2) + Math.sin(item.rot) * sign * (width - .08),
        (item.hinge === 'right' ? cz - Math.sin(item.rot) * width / 2 : cz + Math.sin(item.rot) * width / 2) + Math.cos(item.rot) * sign * (width - .08),
      )
      return <g key={item.id} data-generated-door={item.id} role="button" tabIndex={0} className="cursor-pointer" onClick={() => onSelectItem?.(item.id)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') onSelectItem?.(item.id) }}>
        <title>{t('Select generated door')}</title>
        <line x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} stroke={selectedItemId === item.id ? '#4f46e5' : '#f97316'} strokeWidth={selectedItemId === item.id ? 10 : 5} />
        <line x1={hinge[0]} y1={hinge[1]} x2={leafEnd[0]} y2={leafEnd[1]} stroke="#c2410c" strokeWidth="3" strokeDasharray="8 4" />
        <circle cx={hinge[0]} cy={hinge[1]} r="5" fill="#9a3412" />
      </g>
    })}
    {preview.openingDiagnostics?.filter(entry=>entry.reason!=='accepted').map((entry,index)=>{
      const x=entry.imageX*1000,y=entry.imageY*previewHeight,color=entry.reason==='strict-filter'?'#f59e0b':'#dc2626'
      const reason = t(OPENING_REASON[entry.reason as Exclude<OpeningDiagnosticReason, 'accepted'>])
      return <g key={`rejected:${index}`} aria-label={reason}>
        <title>{reason}</title>
        <circle cx={x} cy={y} r="10" fill="white" stroke={color} strokeWidth="4" />
        <path d={`M${x-5} ${y-5}L${x+5} ${y+5}M${x+5} ${y-5}L${x-5} ${y+5}`} stroke={color} strokeWidth="3" />
      </g>
    })}
  </svg>
}

export function FloorPlanDetection({
  sessionKey,
  plan,
  onClose,
}: Props) {
 const [saved] = useState(() => useFloorPlanEditor.getState().sessions[sessionKey] ?? createFloorPlanEditorSession())
 const [preset, setPreset] =
  useState<DetectionPreset>(saved.preset)

 const [showAdvanced, setShowAdvanced] =
  useState(false)
 const [settingsOpen, setSettingsOpen] = useState(true)
 const [actionsOpen, setActionsOpen] = useState(false)

 const [options, setOptions] = useState(saved.options)

  // Recalibration remounts this panel (its key includes the width). Regions are normalized, so keep the user's
  // corrections and only bring metres up to date; the notice suggests detecting again for metre-based thresholds.
  const [recalibrated] = useState(() => Boolean(saved.rooms && saved.referenceWidth && saved.referenceWidth !== plan.width))
  const [rooms, setRooms] =
    useState<DetectedRoom[] | null>(() => saved.rooms && saved.referenceWidth ? rescaleDetectedRooms(saved.rooms, saved.referenceWidth, plan.width) : saved.rooms)
    const [wallMask, setWallMask] = useState(saved.wallMask)
    const [showWalls, setShowWalls] = useState(saved.showWalls)

  const [selectedRoom, setSelectedRoom] =
  useState<number | null>(saved.selectedRoom)

  const [tool, setTool] = useState<BoundaryTool | 'select'>(saved.tool)
  const [thicknessM, setThicknessM] = useState(saved.thicknessM)
  const [snap, setSnap] = useState(saved.snap)
  const [edits, setEdits] = useState<BoundaryEdit[]>(saved.edits)
  const [roomEdits, setRoomEdits] = useState(saved.roomEdits)
  const [history, setHistory] = useState<CorrectionSnapshot[]>(saved.history)
  const [activeOptions, setActiveOptions] = useState<DetectionOptions | null>(saved.activeOptions)
  const [mergeTarget, setMergeTarget] = useState<number | null>(saved.mergeTarget)
  const roomActions = useRef<HTMLDetailsElement | null>(null)
  const chosenRoom = rooms?.find(room => room.id === selectedRoom)
  const [importPreview, setImportPreview] = useState<FloorPlanImport | null>(null)
  const [candidateSummary, setCandidateSummary] = useState<{ mask: string; counts: OpeningCandidateCounts } | null>(null)
  const [previewExpanded, setPreviewExpanded] = useState(false)
  const [previewScale, setPreviewScale] = useState(1)
  const [previewLayer, setPreviewLayer] = useState<PreviewLayer>('compare')
  const [selectedGeneratedItemId, setSelectedGeneratedItemId] = useState<string | null>(null)
  const previewViewport = useRef<HTMLDivElement | null>(null)
  const previewDrag = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const [includeDoors, setIncludeDoors] = useState(saved.includeDoors)
  const [includeWindows, setIncludeWindows] = useState(saved.includeWindows)
  const [narrowOpenings, setNarrowOpenings] = useState(saved.narrowOpenings)
  const [adaptiveDoorWidths, setAdaptiveDoorWidths] = useState(saved.adaptiveDoorWidths)
  const [cleanGeometry, setCleanGeometry] = useState(saved.cleanGeometry)
  const [strictOpenings, setStrictOpenings] = useState(saved.strictOpenings)
  const [importError, setImportError] = useState('')
  const [importBusy, setImportBusy] = useState(false)
  const [workspaceOpen, setWorkspaceOpen] = useState(saved.workspaceOpen)
  const [detecting, setDetecting] = useState(false)
  const [detectError, setDetectError] = useState('')
  const [skippedRegions, setSkippedRegions] = useState(0)
  const importRevision = useRef(0)
  const referenceSnapshot = useRef({ image: plan.image, width: plan.width })
  const level = useLayout(activeLevel)
  // A result belongs to the exact data URL it was decoded from. This prevents
  // a slower previous detection from replacing counts for the current mask.
  const candidateCounts = candidateSummary?.mask === wallMask ? candidateSummary.counts : null
  const selectedGeneratedDoor = importPreview?.items.find(item => item.id === selectedGeneratedItemId && item.kind === 'door') ?? null
  const validationIssues = importPreview ? validateFloorPlanImport(importPreview) : []
  const generationBlocked = validationIssues.some(issue => issue.severity === 'error')
  useEffect(() => {
    useFloorPlanEditor.getState().save(sessionKey, { preset, options, rooms, wallMask, showWalls, selectedRoom, tool, thicknessM, snap, edits, roomEdits, history, activeOptions, mergeTarget, includeDoors, includeWindows, narrowOpenings, adaptiveDoorWidths, cleanGeometry, strictOpenings, workspaceOpen, referenceWidth: rooms ? plan.width : null })
  }, [sessionKey, preset, options, rooms, wallMask, showWalls, selectedRoom, tool, thicknessM, snap, edits, roomEdits, history, activeOptions, mergeTarget, includeDoors, includeWindows, narrowOpenings, adaptiveDoorWidths, cleanGeometry, strictOpenings, workspaceOpen, plan.width])
  // Only a workspace that is really on screen hides the 3D toolbars and blocks 3D shortcuts (App.tsx). Switching floor
  // or home unmounts this panel, which releases it even though the session remembers the workspace for later.
  useEffect(() => {
    if (!workspaceOpen) return
    const store = useFloorPlanEditor.getState()
    store.setActiveWorkspace(sessionKey)
    return () => {
      if (useFloorPlanEditor.getState().activeWorkspace === sessionKey) useFloorPlanEditor.getState().setActiveWorkspace(null)
    }
  }, [workspaceOpen, sessionKey])
  useEffect(() => {
    importRevision.current++
    // The preview is derived from every dependency below. Clear it atomically
    // so stale generated geometry can never be committed after an edit.
    // oxlint-disable-next-line react/set-state-in-effect
    setImportPreview(null); setPreviewExpanded(false); setSelectedGeneratedItemId(null); setImportError(''); setImportBusy(false)
  }, [rooms, wallMask, plan.image, plan.width, plan.x, plan.z, plan.rotation, level?.id, includeDoors, includeWindows, narrowOpenings, adaptiveDoorWidths, cleanGeometry, strictOpenings])
  // React's wheel listeners are passive (preventDefault is ignored and the page zooms): register a real one.
  useEffect(() => {
    const node = previewViewport.current
    if (!node || !previewExpanded) return
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      setPreviewScale(scale => Math.max(.25, Math.min(5, scale * Math.exp(-event.deltaY * (event.ctrlKey ? .01 : .0015)))))
    }
    node.addEventListener('wheel', wheel, { passive: false })
    return () => node.removeEventListener('wheel', wheel)
  }, [previewExpanded, importPreview])
  useEffect(() => {
    if (!wallMask) return
    let cancelled = false
    void readOpeningMask(wallMask).then(mask => {
      if (!cancelled) setCandidateSummary({ mask: wallMask, counts: countOpeningCandidates(mask) })
    }).catch(() => {
      if (!cancelled) setCandidateSummary(null)
    })
    return () => { cancelled = true }
  }, [wallMask])

  async function previewImport() {
    if (!rooms?.length || !wallMask) return
    const revision = ++importRevision.current
    setImportBusy(true); setImportError(''); setImportPreview(null)
    try {
      const mask = await readOpeningMask(wallMask)
      if (revision === importRevision.current) {
        setImportPreview(buildFloorPlanImport(plan, rooms, mask, {doors:includeDoors,windows:includeWindows,narrowOpenings,adaptiveDoorWidths,cleanGeometry,strictOpenings}))
        setPreviewScale(1)
        setPreviewLayer('compare')
        setSelectedGeneratedItemId(null)
        setPreviewExpanded(true)
      }
    } catch (error) {
      if (revision === importRevision.current) setImportError(error instanceof Error ? error.message : String(error))
    } finally {
      if (revision === importRevision.current) setImportBusy(false)
    }
  }

  function commitImport() {
    if (!importPreview) return
    if (generationBlocked) {
      setImportError(t('Resolve the readiness errors before generating the floor plan.'))
      return
    }
    const state = useLayout.getState(), target = activeLevel(state)
    if (!state.layout || !target || target.id !== level?.id || target.rooms.length || target.items.length) {
      setImportError(t('Generate into an empty level to protect existing rooms and items.')); return
    }
    state.setLayout({ ...state.layout, levels: state.layout.levels.map(l => l.id === target.id ? { ...l, rooms: importPreview.rooms, items: importPreview.items } : l) }, state.unplaced)
    state.setLevel(target.id)
    state.setMode('edit')
    useReferencePlan.getState().update(sessionKey, { visible: false })
    useView.getState().setPlan(false)
    useFloorPlanEditor.getState().save(sessionKey, { workspaceOpen: false })
    setWorkspaceOpen(false)
    onClose()
    // The scene uses frameloop="demand". Request again after React mounts the
    // generated meshes so users never need to enter and exit Walk to see them.
    markShadows(12)
    kick()
    window.requestAnimationFrame(() => {
      useView.getState().request({ kind: 'house' })
      markShadows(12)
      kick()
    })
  }

  function editGeneratedDoor(patch: Parameters<typeof updateGeneratedDoor>[2]) {
    if (!importPreview || !selectedGeneratedDoor) return
    const result = updateGeneratedDoor(importPreview, selectedGeneratedDoor.id, patch)
    if (!result.ok) {
      setImportError(result.reason)
      return
    }
    setImportError('')
    setImportPreview(result.preview)
  }

  function clearCorrections() {
    setHistory([]); setEdits([]); setRoomEdits(false); setTool('select')
    setMergeTarget(null)
    setActionsOpen(false)
  }

  // Reference replacement or recalibration invalidates image coordinates.
  useEffect(() => {
    const previous = referenceSnapshot.current
    referenceSnapshot.current = { image: plan.image, width: plan.width }
    // Mounting can restore an existing memory-only session. Reset only when
    // the already-mounted editor observes a genuinely different reference.
    if (previous.image === plan.image && previous.width === plan.width) return
    // This is prop-driven invalidation, not derived display state. Keeping old
    // corrections would silently apply normalized points to a different image.
    // oxlint-disable-next-line react/set-state-in-effect
    setRooms(null); setWallMask(''); setSelectedRoom(null); setActiveOptions(null)
    clearCorrections()
    setSettingsOpen(true)
  }, [plan.image, plan.width])

  function remember() {
    if (rooms === null) return
    setHistory(previous => [...previous.slice(-11), { rooms, wallMask, edits, roomEdits }])
  }

  function undo() {
    const previous = history[history.length - 1]
    if (!previous) return
    setRooms(previous.rooms); setWallMask(previous.wallMask); setEdits(previous.edits)
    setRoomEdits(previous.roomEdits); setHistory(history.slice(0, -1))
    setSelectedRoom(null); setMergeTarget(null)
  }

  function selectRoom(id: number) {
    setSelectedRoom(previous => previous === id ? null : id)
    setMergeTarget(null)
    setActionsOpen(true)
  }

  function changeRooms(next: DetectedRoom[]) {
    remember(); setRooms(next); setRoomEdits(true)
  }

  /**
   * Detection runs on the main thread and takes a noticeable moment on large images. Let the browser paint the busy
   * state first, and report a failure instead of breaking the panel.
   */
  async function detectAsync(detectionOptions: DetectionOptions, list: BoundaryEdit[]) {
    setDetecting(true); setDetectError('')
    try {
      await new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)))
      return detectFloorPlan(plan, detectionOptions, list)
    } catch (error) {
      setDetectError(t('Room detection failed: {reason}', { reason: error instanceof Error ? error.message : String(error) }))
      return null
    } finally {
      setDetecting(false)
    }
  }

  async function applyBoundary(edit: BoundaryEdit) {
    if (!activeOptions || rooms === null || detecting) return
    if (roomEdits && !window.confirm(t('Redetecting boundaries will reset room names, groups and exclusions. Continue? You can undo this change.'))) return
    const next = [...edits, edit]
    const result = await detectAsync(activeOptions, next)
    if (!result) return
    remember(); setEdits(next); setRooms(result.rooms); setWallMask(result.wallMask); setSkippedRegions(result.skippedRegions ?? 0)
    setRoomEdits(false); setSelectedRoom(null); setMergeTarget(null)
  }

  async function detectRooms() {
    if (detecting) return
    if ((edits.length || roomEdits) && !window.confirm(t('Detecting again discards manual corrections. Continue?'))) return
    const used = { ...options }
    const result = await detectAsync(used, [])
    if (!result) return
    setRooms(result.rooms)
    setWallMask(result.wallMask)
    setSkippedRegions(result.skippedRegions ?? 0)
    setSelectedRoom(null)
    clearCorrections()
    setActiveOptions(used)
    setSettingsOpen(false)
    setWorkspaceOpen(true)
  }

  const image = useMemo(
    () => plan.image.toDataURL('image/png'),
    [plan.image],
  )

  return (
    <div className="grid gap-3 rounded-xl border border-line p-3">

      {workspaceOpen && createPortal(<FloorPlanWorkspace
        plan={plan}
        image={image}
        wallMask={wallMask}
        rooms={rooms}
        selectedRoom={selectedRoom}
        tool={tool}
        thicknessM={thicknessM}
        snap={snap}
        showWalls={showWalls}
        canUndo={history.length > 0}
        busy={detecting}
        onTool={value => { setTool(value); if (value !== 'select') setShowWalls(true) }}
        onThicknessM={setThicknessM}
        onSnap={setSnap}
        onShowWalls={setShowWalls}
        onSelectRoom={selectRoom}
        onBoundary={applyBoundary}
        onUndo={undo}
        onReturn={() => setWorkspaceOpen(false)}
      />, document.body)}

      {previewExpanded && importPreview && createPortal(
        <section className="pointer-events-auto fixed bottom-0 left-0 top-16 z-[26] flex flex-col bg-ground/98 lg:right-(--panel)" aria-label={t('Generated room geometry preview')}>
          <header className="flex items-center gap-2 border-b border-line bg-card px-4 py-3 shadow">
            <strong className="text-sm">{t('Preview 3D floor plan')}</strong>
            <div className="ml-auto flex rounded-lg border border-line bg-surface p-1" aria-label={t('Preview layers')}>
              {(Object.keys(PREVIEW_LAYER_LABEL) as PreviewLayer[]).map(layer => <button key={layer} type="button" aria-pressed={previewLayer === layer} onClick={() => setPreviewLayer(layer)} className={`rounded px-2 py-1 text-xs ${previewLayer === layer ? 'bg-brand text-white' : ''}`}>{t(PREVIEW_LAYER_LABEL[layer])}</button>)}
            </div>
            <button type="button" title={t('Fit to view')} onClick={() => {
              setPreviewScale(1)
              const node = previewViewport.current
              if (node) { node.scrollLeft = 0; node.scrollTop = 0 }
            }} className="rounded-lg border border-line bg-surface p-2"><Focus size={16} /></button>
            <button type="button" title={t('Zoom out')} onClick={() => setPreviewScale(scale => Math.max(.25, scale / 1.25))} className="rounded-lg border border-line bg-surface p-2"><Minus size={16} /></button>
            <span className="w-12 text-center text-xs">{Math.round(previewScale * 100)}%</span>
            <button type="button" title={t('Zoom in')} onClick={() => setPreviewScale(scale => Math.min(5, scale * 1.25))} className="rounded-lg border border-line bg-surface p-2"><Plus size={16} /></button>
            <button type="button" title={t('Cancel preview')} onClick={() => setPreviewExpanded(false)} className="rounded-lg bg-brand p-2 text-white"><X size={16} /></button>
          </header>
          <div ref={previewViewport} data-generated-preview-viewport className="relative flex-1 cursor-grab overflow-auto p-4 active:cursor-grabbing"
            onPointerDown={event => {
              if (event.button !== 0) return
              const node = event.currentTarget
              previewDrag.current = { x: event.clientX, y: event.clientY, left: node.scrollLeft, top: node.scrollTop }
            }}
            onPointerMove={event => {
              const drag = previewDrag.current
              if (!drag) return
              // Capture only once the pointer really drags: capturing on press sends the click to this viewport
              // instead of the generated door under the pointer, so doors could not be selected here.
              if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
                if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 4) return
                event.currentTarget.setPointerCapture(event.pointerId)
              }
              event.currentTarget.scrollLeft = drag.left - (event.clientX - drag.x)
              event.currentTarget.scrollTop = drag.top - (event.clientY - drag.y)
            }}
            onPointerUp={event => { previewDrag.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) }}
            onPointerCancel={() => { previewDrag.current = null }}>
            <div className="relative mx-auto h-full min-h-[500px] min-w-[700px] overflow-hidden rounded-xl bg-white shadow-2xl" style={{ width: `${previewScale * 100}%`, height: `${previewScale * 100}%` }}>
              {(previewLayer === 'reference' || previewLayer === 'corrected' || previewLayer === 'compare') && <img src={image} alt={t('Reference floor plan')} draggable={false} className={`absolute inset-0 h-full w-full ${previewLayer === 'compare' ? 'opacity-40' : ''}`} />}
              {(previewLayer === 'corrected' || previewLayer === 'compare') && wallMask && <img src={wallMask} alt="" aria-hidden="true" draggable={false} className={`pointer-events-none absolute inset-0 h-full w-full ${previewLayer === 'compare' ? 'opacity-30' : ''}`} />}
              {(previewLayer === 'generated' || previewLayer === 'compare') && <GeneratedGeometrySvg plan={plan} preview={importPreview} selectedItemId={selectedGeneratedItemId} onSelectItem={setSelectedGeneratedItemId} comparison={previewLayer === 'compare'} className="absolute inset-0 h-full w-full" />}
            </div>
          </div>
        </section>, document.body)}

      <div className="text-sm font-semibold">
        {t('Floor plan detection')}
      </div>

      {!workspaceOpen && <button type="button" onClick={() => setWorkspaceOpen(true)} className="rounded-lg bg-indigo-600 p-2 font-semibold text-white">{t('Open 2D workspace')}</button>}

      <details open={settingsOpen} onToggle={event => setSettingsOpen(event.currentTarget.open)} className="rounded-lg border border-line p-2 text-xs">
      <summary className="cursor-pointer font-semibold">{t('Detection settings')} · {t(PRESET_LABEL[preset])}</summary>
      <div className="mt-3 grid gap-3">
      <p className="text-xs opacity-70">
        {t('Detect possible rooms from the reference image.')}
      </p>
      {/* Floor plan detection preset */}
<label className="grid gap-2 text-xs">

  <span className="font-medium">
    {t('Floor plan type')}
  </span>

  <select
    value={preset}
    onChange={event => {
      if ((edits.length || roomEdits) && !window.confirm(t('Changing the preset discards manual corrections. Continue?'))) return
      const value =
        event.target.value as DetectionPreset

      setPreset(value)
      setOptions({
        ...DETECTION_PRESETS[value],
      })

      setRooms(null)
      setWallMask('')
      setSelectedRoom(null)
      clearCorrections()
      setActiveOptions(null)
    }}
    className="w-full cursor-pointer rounded-lg
      border border-line bg-card p-3 text-sm"
  >
    <option value="detailed">
      {t('Detailed black and white')}
    </option>

    <option value="simple">
      {t('Simple architectural')}
    </option>

    <option value="colored">
      {t('Colored architectural')}
    </option>

    <option value="blueprint">
      {t('Architectural blueprint')}
    </option>

    <option value="hatched">
      {t('Hatched architectural blueprint')}
    </option>

    <option value="furnished">
      {t('Photorealistic furnished')}
    </option>
  </select>
</label>

{(preset === 'furnished' || preset === 'hatched') && (
  <p className="text-xs text-orange-400">
    {t('This floor plan type may require manual corrections.')}
  </p>
)}

{/* Advanced settings toggle */}
<button
  type="button"
  aria-expanded={showAdvanced}
  onClick={() => setShowAdvanced(
    previous => !previous,
  )}
  className="flex w-full items-center justify-between
    rounded-lg border border-line p-3 text-xs
    hover:bg-indigo-500/10"
>
  <span>
    {t('Advanced detection settings')}
  </span>

  <span aria-hidden="true">
    {showAdvanced ? '−' : '+'}
  </span>
</button>
{showAdvanced && (
  <div className="grid gap-3">
      <label className="flex items-start gap-2 text-xs">
        <input type="checkbox" checked={!!options.exteriorWindowsOnly}
          onChange={event => setOptions(previous => ({ ...previous, exteriorWindowsOnly: event.target.checked }))} />
        <span>{t('Prefer exterior windows')}<span className="block opacity-70">{t('Marks uncertain interior windows as repaired gaps instead. Disable for interior glazing.')}</span></span>
      </label>
      <label className="flex items-start gap-2 text-xs">
        <input type="checkbox" checked={!!options.neutralWallFilter}
          onChange={event => setOptions(previous => ({ ...previous, neutralWallFilter: event.target.checked }))} />
        <span>{t('Filter furniture colors')}<span className="block opacity-70">{t('Prefers dark neutral walls in furnished plans.')}</span></span>
      </label>
      <label className="flex items-start gap-2 text-xs">
        <input type="checkbox" checked={!!options.suppressDetachedObjects}
          onChange={event => setOptions(previous => ({ ...previous, suppressDetachedObjects: event.target.checked }))} />
        <span>{t('Suppress small detached objects')}<span className="block opacity-70">{t('Disable if the plan contains freestanding walls.')}</span></span>
      </label>
      {/* Wall Darkness threshold */}
      <label className="grid gap-1 text-xs">
        <div className="flex justify-between">
          <span>{t('Wall detection threshold')}</span>
          <span>{options.threshold}</span>
        </div>

        <input
          type="range"
          min={40}
          max={200}
          step={5}
          value={options.threshold}
          onChange={event => setOptions(previous => ({
            ...previous,
            threshold: Number(event.target.value),
          }))}
        />
      </label>
      {/* Window detection threshold */}
<label className="grid gap-1 text-xs">
  <div className="flex justify-between">
    <span>{t('Window detection threshold')}</span>
    <span>{options.windowThreshold}</span>
  </div>

  <input
    type="range"
    min={40}
    max={240}
    step={5}
    value={options.windowThreshold}
    onChange={event => setOptions(previous => ({
      ...previous,
      windowThreshold: Number(event.target.value),
    }))}
  />
</label>

      {/* Minimum wall length */}
      <label className="grid gap-1 text-xs">
        <div className="flex justify-between">
          <span>{t('Minimum wall length')}</span>
          <span>{options.minWallLength.toFixed(2)} m</span>
        </div>

        <input
          type="range"
          min={0.3}
          max={2}
          step={0.05}
          value={options.minWallLength}
          onChange={event => setOptions(previous => ({
            ...previous,
            minWallLength: Number(event.target.value),
          }))}
        />
      </label>
      {/* Minimum wall thickness */}
<label className="grid gap-1 text-xs">
  <div className="flex justify-between">
    <span>{t('Minimum wall thickness')}</span>
    <span>
      {(options.minWallThickness * 100).toFixed(0)} cm
    </span>
  </div>

  <input
    type="range"
    min={0.02}
    max={0.3}
    step={0.01}
    value={options.minWallThickness}
    onChange={event => setOptions(previous => ({
      ...previous,
      minWallThickness: Number(event.target.value),
    }))}
  />
</label>

      {/* Doorway gap */}
      <label className="grid gap-1 text-xs">
        <div className="flex justify-between">
          <span>{t('Maximum doorway gap')}</span>
          <span>{options.maxDoorGap.toFixed(2)} m</span>
        </div>

        <input
          type="range"
          min={0}
          max={2.5}
          step={0.1}
          value={options.maxDoorGap}
          onChange={event => setOptions(previous => ({
            ...previous,
            maxDoorGap: Number(event.target.value),
          }))}
        />
      </label>
      {/* Maximum window gap */}
<label className="grid gap-1 text-xs">
  <div className="flex justify-between">
    <span>{t('Maximum window gap')}</span>

    <span>
      {options.maxWindowGap.toFixed(2)} m
    </span>
  </div>

  <input
    type="range"
    min={0}
    max={6}
    step={0.1}
    value={options.maxWindowGap}
    onChange={event => setOptions(previous => ({
      ...previous,
      maxWindowGap: Number(event.target.value),
    }))}
  />
</label>

{/* Maximum wall repair gap */}
<label className="grid gap-1 text-xs">

  <div className="flex justify-between">
    <span>
      {t('Maximum wall repair gap')}
    </span>

    <span>
      {(options.maxRepairGap * 100).toFixed(0)} cm
    </span>
  </div>

  <input
    type="range"
    min={0}
    max={0.30}
    step={0.01}
    value={options.maxRepairGap}
    onChange={event => setOptions(previous => ({
      ...previous,
      maxRepairGap: Number(event.target.value),
    }))}
  />

</label>

      <label className="grid gap-1 text-xs">
        <div className="flex justify-between">
          <span>{t('Hatch gap closing radius')}</span>
          <span>{options.hatchRadius} px</span>
        </div>
        <input
          type="range"
          min={0}
          max={6}
          step={1}
          value={options.hatchRadius}
          onChange={event => setOptions(previous => ({
            ...previous,
            hatchRadius: Number(event.target.value),
          }))}
        />
        <p className="opacity-70">
          {t('Fills small gaps in patterned walls before detection. Keep at zero for solid walls.')}
        </p>
      </label>

      {/* Minimum room area */}
      {preset === 'hatched' && (
        <label className="flex items-start gap-2 text-xs">
          <input type="checkbox" checked={!!options.hatchNoiseFilter}
            onChange={event => setOptions(previous => ({ ...previous, hatchNoiseFilter: event.target.checked }))} />
          <span>{t('Suppress hatch drawing noise')}
            <span className="block opacity-70">{t('Reduces thin annotation and furniture strokes. Disable if thin walls are missing.')}</span>
          </span>
        </label>
      )}
      <label className="grid gap-1 text-xs">
        <div className="flex justify-between">
          <span>{t('Minimum room area')}</span>
          <span>{options.minRoomArea.toFixed(1)} m²</span>
        </div>

        <input
          type="range"
          min={0.5}
          max={5}
          step={0.5}
          value={options.minRoomArea}
          onChange={event => setOptions(previous => ({
            ...previous,
            minRoomArea: Number(event.target.value),
          }))}
        />
      </label>
          <button
      type="button"
      onClick={() => {
        if ((edits.length || roomEdits) && !window.confirm(t('Resetting the preset discards manual corrections. Continue?'))) return
        setOptions({
          ...DETECTION_PRESETS[preset],
        })

        setRooms(null)
        setWallMask('')
        setSelectedRoom(null)
        clearCorrections()
        setActiveOptions(null)
      }}
      className="rounded-lg border border-line
        p-2 text-xs hover:bg-indigo-500/10"
    >
      {t('Reset preset settings')}
    </button>

  </div>
)}

      </div>
      </details>
      <button
        type="button"
        disabled={detecting}
        onClick={() => void detectRooms()}
        className="w-full rounded-lg bg-indigo-600 px-3 py-2.5
          text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-60"
      >
        {detecting ? t('Detecting rooms…') : t('Detect rooms')}
      </button>
      {detectError && <p role="alert" className="text-xs text-orange-400">{detectError}</p>}
      {recalibrated && rooms !== null && <p className="text-xs text-orange-400">{t('The reference scale changed. Room sizes were updated; detect again so wall and door thresholds use the new scale.')}</p>}

      {rooms !== null && activeOptions !== null && (
        <div className="grid gap-2 rounded-lg border border-line p-2 text-xs">
            <details ref={roomActions} open={actionsOpen} onToggle={event => setActionsOpen(event.currentTarget.open)} className="rounded-lg border border-indigo-400/50 p-2">
              <summary className="cursor-pointer font-semibold">{t('Room actions')} · {t('Rename')} / {t('Merge rooms')} / {t('Exclude')}</summary>
              <div className="mt-2 grid gap-2">
              <label className="grid gap-1">
                <span className="font-semibold">{t('Room actions')}</span>
                <select aria-label={t('Selected room')} value={selectedRoom ?? ''}
                  onChange={event => { setSelectedRoom(event.target.value ? Number(event.target.value) : null); setMergeTarget(null) }}
                  className="w-full rounded border border-line bg-card p-2">
                  <option value="">{t('Choose a room or click the preview')}</option>
                  {rooms.map(room => <option key={room.id} value={room.id}>{room.name || t('Room {n}', { n: room.id })} · {room.area.toFixed(2)} m²</option>)}
                </select>
              </label>
              <label className="grid gap-1">
                <span className="font-semibold">{t('Type')}</span>
                <select aria-label={t('Type')} value={chosenRoom?.spaceType ?? inferredSpaceType(chosenRoom?.name)} disabled={!chosenRoom}
                  onChange={event => {
                    if (!chosenRoom) return
                    const spaceType=event.target.value as DetectedSpaceType
                    changeRooms(rooms.map(room=>room.id===chosenRoom.id?{...room,spaceType}:room))
                  }} className="w-full rounded border border-line bg-card p-2 disabled:opacity-50">
                  <option value="indoor">{t(SPACE_LABEL.indoor)}</option>
                  <option value="patio">{t(SPACE_LABEL.patio)} / {t('Terrace')}</option>
                  <option value="garden">{t(SPACE_LABEL.garden)}</option>
                  <option value="lawn">{t(SPACE_LABEL.lawn)}</option>
                </select>
                <span className="opacity-70">{t('Patio, garden and lawn spaces are generated roofless.')}</span>
              </label>
              <form className="flex gap-1" key={`${chosenRoom?.id ?? ''}:${chosenRoom?.name || ''}`} onSubmit={event => {
                event.preventDefault()
                if (!chosenRoom) return
                const name = String(new FormData(event.currentTarget).get('roomName') || '').trim()
                if (name !== (chosenRoom.name || '')) changeRooms(rooms.map(room => room.id === chosenRoom.id ? { ...room, name: name || undefined, ...(!room.spaceType&&inferredSpaceType(name)!=='indoor'?{spaceType:inferredSpaceType(name)}:{}) } : room))
              }}>
                <input name="roomName" aria-label={t('Room name')} defaultValue={chosenRoom?.name || ''} placeholder={t('Enter room name')}
                  disabled={!chosenRoom} maxLength={80} className="min-w-0 flex-1 rounded border border-line bg-card p-2 disabled:opacity-50" />
                <button disabled={!chosenRoom} type="submit" className="rounded border border-indigo-400 px-2 disabled:opacity-40">{t('Rename')}</button>
              </form>
              <div className="flex gap-1">
                <select aria-label={t('Room to merge')} value={mergeTarget ?? ''} disabled={!chosenRoom}
                  onChange={event => setMergeTarget(event.target.value ? Number(event.target.value) : null)}
                  className="min-w-0 flex-1 rounded border border-line bg-card p-2 disabled:opacity-50">
                  <option value="">{t('Choose another room')}</option>
                  {rooms.filter(room => room.id !== chosenRoom?.id).map(room => <option key={room.id} value={room.id}>{room.name || t('Room {n}', { n: room.id })}</option>)}
                </select>
                <button type="button" disabled={!chosenRoom || mergeTarget === null} className="rounded border border-indigo-400 px-2 disabled:opacity-40" onClick={() => {
                  const target = rooms.find(room => room.id === mergeTarget)
                  if (!chosenRoom || !target || target.id === chosenRoom.id) return
                  changeRooms(rooms.filter(room => room.id !== target.id).map(room => room.id === chosenRoom.id ? mergeDetectedRooms(room, target) : room))
                  setMergeTarget(null)
                }}>{t('Merge rooms')}</button>
              </div>
              <button type="button" disabled={!chosenRoom} className="rounded border border-line p-2 text-orange-400 disabled:opacity-40" onClick={() => {
                if (!chosenRoom) return
                changeRooms(rooms.filter(room => room.id !== chosenRoom.id)); setSelectedRoom(null); setMergeTarget(null)
              }}>{t('Exclude selected room')}</button>
              <p className="opacity-70">{t('Merge groups regions without removing walls. Use Erase to remove a physical wall.')}</p>
              </div>
            </details>
          {(edits.length > 0 || roomEdits) && <span className="text-indigo-300">{t('Manual corrections applied')}</span>}
        </div>
      )}

            {rooms !== null && (
        <>
          <details className="rounded-lg border border-line p-2 text-xs">
          <summary className="cursor-pointer font-semibold">
            {t('Detected rooms')}: {rooms.length}
          </summary>

          {skippedRegions > 0 && (
            <p className="mt-1 text-xs text-orange-400">
              {tn(skippedRegions, '{count} enclosed region was left out as too small, narrow or irregular. Lower Minimum room area, or split it with a Virtual boundary.', '{count} enclosed regions were left out as too small, narrow or irregular. Lower Minimum room area, or split them with a Virtual boundary.')}
            </p>
          )}
          {rooms.length === 0 && (
            <p className="text-xs opacity-70">
              {t('No enclosed rooms detected. Adjust detection settings and try again.')}
            </p>
          )}

          <div className="mt-2 grid max-h-64 gap-2 overflow-y-auto">
            {rooms.map(room => (
              <button
                key={room.id}
                type="button"
                aria-pressed={selectedRoom === room.id}
                onClick={() => {
                  setTool('select'); selectRoom(room.id)
                  requestAnimationFrame(() => roomActions.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }))
                }}
                className={`w-full rounded-lg border p-3
                  text-left text-xs transition-colors
                  ${
                    selectedRoom === room.id
                      ? 'border-indigo-400 bg-indigo-500/20'
                      : 'border-line hover:bg-indigo-500/10'
                  }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold">
                    {room.name || t('Room {n}', { n: room.id })}
                  </span>

                  <span>
                    {room.area.toFixed(2)} m²
                  </span>
                </div>

                <div className="mt-1 opacity-80">
                  {room.widthM.toFixed(2)} ×{' '}
                  {room.depthM.toFixed(2)} m{(room.spaceType ?? inferredSpaceType(room.name)) !== 'indoor' ? ` · ${t(SPACE_LABEL[room.spaceType ?? inferredSpaceType(room.name)])}` : ''}
                </div>
              </button>
            ))}
          </div>
          </details>
          {rooms.length > 0 && <div className="grid gap-2 rounded-lg border border-indigo-400/50 p-2 text-xs">
            {candidateCounts && <p className="rounded border border-line bg-card p-2"><span className="font-semibold">{t('Detected opening candidates:')}</span> {tn(candidateCounts.doors, '{count} door', '{count} doors')} · {tn(candidateCounts.windows, '{count} window', '{count} windows')} · {tn(candidateCounts.wallOpenings, '{count} doorless opening', '{count} doorless openings')}</p>}
            <label className="flex items-start gap-2"><input type="checkbox" checked={cleanGeometry} onChange={event=>setCleanGeometry(event.target.checked)} /><span>{t('Clean up small wall notches and protrusions')}<span className="block opacity-70">{t('Simplifies shallow irregularities in the generated geometry. Does not change your detection overlay.')}</span></span></label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={includeDoors} onChange={event=>setIncludeDoors(event.target.checked)} />{t('Automatically place doors')}</label>
            {includeDoors && <label className="flex items-center gap-2"><input type="checkbox" checked={adaptiveDoorWidths} onChange={event=>setAdaptiveDoorWidths(event.target.checked)} />{t('Try narrower hinged doors when standard doors do not fit')}</label>}
            {includeDoors && <label className="flex items-center gap-2"><input type="checkbox" checked={narrowOpenings} onChange={event=>setNarrowOpenings(event.target.checked)} />{t('Allow narrow doorless openings when doors do not fit')}</label>}
            <label className="flex items-center gap-2"><input type="checkbox" checked={includeWindows} onChange={event=>setIncludeWindows(event.target.checked)} />{t('Automatically place fixed exterior windows')}</label>
            {(includeDoors || includeWindows) && <label className="flex items-start gap-2"><input type="checkbox" checked={strictOpenings} onChange={event=>setStrictOpenings(event.target.checked)} /><span>{t('Use stricter opening validation')}<span className="block opacity-70">{t('Rejects ambiguous shapes and openings that do not closely align with a generated wall. May omit genuine openings.')}</span></span></label>}
            <p className="opacity-70">{t('By default, generate clean rooms and walls only. Add doors and windows using the normal editor.')}</p>
            <button type="button" disabled={importBusy || !level || !!level.rooms.length || !!level.items.length} onClick={previewImport} className="rounded-lg bg-indigo-600 p-3 font-semibold text-white disabled:opacity-50">
              {importBusy ? t('Preparing 3D plan…') : t('Preview 3D floor plan')}
            </button>
            {(!level || level.rooms.length > 0 || level.items.length > 0) && <p>{t('Generate into an empty level to protect existing rooms and items.')}</p>}
            {importError && <p role="alert" className="text-orange-400">{importError}</p>}
            {importPreview && <>
              <div className="relative">
                <GeneratedGeometrySvg plan={plan} preview={importPreview} selectedItemId={selectedGeneratedItemId} onSelectItem={setSelectedGeneratedItemId} className="w-full rounded bg-white" />
                <button data-expand-generated-preview type="button" title={t('Preview 3D floor plan')} onClick={() => { setPreviewScale(1); setPreviewExpanded(true) }} className="absolute right-2 top-2 rounded-lg bg-card/90 p-2 text-ink shadow"><Maximize2 size={16} /></button>
              </div>
              <p className="opacity-70">{t('Select a generated door in the preview to adjust its type, width, hinge or opening direction.')}</p>
              {selectedGeneratedDoor && <GeneratedDoorEditor door={selectedGeneratedDoor} onChange={editGeneratedDoor} onClose={() => setSelectedGeneratedItemId(null)} />}
              <p>{tn(importPreview.rooms.length, '{count} room', '{count} rooms')} · {tn(importPreview.items.filter(i=>i.kind==='door'&&i.variant!=='opening').length, '{count} door', '{count} doors')} · {tn(importPreview.items.filter(i=>i.kind==='window').length, '{count} window', '{count} windows')} · {tn(importPreview.items.filter(i=>i.kind==='door'&&i.variant==='opening').length, '{count} doorless opening', '{count} doorless openings')}</p>
              <p className="opacity-80">{t('Uses native 2.6 m walls. Review the generated geometry in the editor.')}{includeDoors && ` ${t('Standard doors are 1 m wide; narrower doors are optional. Adjust up to 1.2 m in the editor.')}`}</p>
              {!!importPreview.virtualBoundaries && <p className="text-teal-400">{tn(importPreview.virtualBoundaries, '{count} virtual room boundary', '{count} virtual room boundaries')}</p>}
              {importPreview.unresolvedVirtualBoundary && <p className="text-orange-400">{t('Some virtual boundaries were not matched to a complete shared wall. Review the geometry before generation.')}</p>}
              <p className="opacity-70">{t('Grouped regions retain their shared room name. Use Erase before generation if a physical partition should be removed.')}</p>
              {!!importPreview.openingDiagnostics?.filter(entry=>entry.reason!=='accepted').length && <details className="rounded border border-orange-400/50 p-2" open>
                <summary className="cursor-pointer font-semibold text-orange-400">{t('{count} rejected or filtered opening candidates', { count: importPreview.openingDiagnostics.filter(entry=>entry.reason!=='accepted').length })} · {t('Details')}</summary>
                <div className="mt-2 grid max-h-56 gap-2 overflow-y-auto">
                  {importPreview.openingDiagnostics.filter(entry=>entry.reason!=='accepted').map((entry,index)=><div key={`${entry.imageX}:${entry.imageY}:${index}`} className="rounded bg-card p-2">
                    <p className="font-semibold">{t(OPENING_KIND_LABEL[entry.kind])} · {entry.widthM.toFixed(2)} × {entry.thicknessM.toFixed(2)} m · {Math.round(entry.imageX*100)}%, {Math.round(entry.imageY*100)}%</p>
                    <p className="opacity-80">{t(OPENING_REASON[entry.reason as Exclude<OpeningDiagnosticReason, 'accepted'>])}</p>
                  </div>)}
                </div>
              </details>}
              <FloorPlanReadiness issues={validationIssues} />
              <button type="button" disabled={generationBlocked} onClick={commitImport} className="rounded-lg bg-indigo-600 p-3 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">{t('Generate 3D floor plan')}</button>
              <button type="button" onClick={()=>setImportPreview(null)} className="rounded border border-line p-2">{t('Cancel preview')}</button>
            </>}
          </div>}
          <button type="button" className="rounded-lg border border-line p-2 text-xs" onClick={() => {
            const blob = new Blob([JSON.stringify({ version: 1, referenceWidthM: plan.width,
              imageWidth: plan.image.width, imageHeight: plan.image.height,
              options: activeOptions, edits, rooms, wallMask }, null, 2)], { type: 'application/json' })
            const url = URL.createObjectURL(blob)
            const anchor = document.createElement('a')
            anchor.href = url; anchor.download = 'corrected-floor-plan.json'; anchor.click()
            window.setTimeout(() => URL.revokeObjectURL(url), 1000)
          }}>{t('Download corrected detection (JSON)')}</button>
          <p className="text-xs opacity-70">{t('Corrections are temporary until you generate the floor plan. Download the corrected detection to retain a copy.')}</p>
        </>
      )}

      <button
        type="button"
        onClick={() => {
          setWorkspaceOpen(false)
        }}
        className="rounded-lg border border-line p-2 text-xs"
      >
        {t('Return to 3D')}
      </button>

    </div>
  )
}
