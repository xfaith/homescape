import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { t } from '@/i18n'
import { detectFloorPlan, DETECTION_PRESETS, mergeDetectedRooms, type BoundaryEdit, type BoundaryTool, type DetectionOptions, type DetectionPreset, type DetectedRoom } from '@/model/floorPlanDetection'
import type { ReferencePlan } from '@/model/referencePlan'
import { buildFloorPlanImport, readOpeningMask, type FloorPlanImport } from '@/model/floorPlanImport'
import { activeLevel, useLayout } from '@/model/layoutStore'
import { wallRuns } from '@/model/geometry'

interface Props {
  plan: ReferencePlan
  onClose: () => void
}

interface CorrectionSnapshot {
  rooms: DetectedRoom[]
  wallMask: string
  edits: BoundaryEdit[]
  roomEdits: boolean
}

const correctionColors: Record<BoundaryTool, string> = {
  wall: '#ef4444', door: '#f97316', window: '#3b82f6', erase: '#ffffff', virtual: '#14b8a6',
}

export function FloorPlanDetection({
  plan,
  onClose,
}: Props) {
 const [preset, setPreset] =
  useState<DetectionPreset>('detailed')

 const [showAdvanced, setShowAdvanced] =
  useState(false)
 const [settingsOpen, setSettingsOpen] = useState(true)
 const [toolsOpen, setToolsOpen] = useState(true)
 const [actionsOpen, setActionsOpen] = useState(false)

 const [options, setOptions] = useState({
  ...DETECTION_PRESETS.detailed,
})

  const [rooms, setRooms] =
    useState<DetectedRoom[] | null>(null)
    const [wallMask, setWallMask] = useState('')
    const [showWalls, setShowWalls] = useState(true)

  const [selectedRoom, setSelectedRoom] =
  useState<number | null>(null)

  const [tool, setTool] = useState<BoundaryTool | 'select'>('select')
  const [thicknessM, setThicknessM] = useState(0.20)
  const [snap, setSnap] = useState(true)
  const [previewZoom, setPreviewZoom] = useState(1)
  const [edits, setEdits] = useState<BoundaryEdit[]>([])
  const [roomEdits, setRoomEdits] = useState(false)
  const [history, setHistory] = useState<CorrectionSnapshot[]>([])
  const [activeOptions, setActiveOptions] = useState<DetectionOptions | null>(null)
  const [mergeTarget, setMergeTarget] = useState<number | null>(null)
  const [draft, setDraft] = useState<BoundaryEdit | null>(null)
  const stroke = useRef<BoundaryEdit | null>(null)
  const roomActions = useRef<HTMLDetailsElement | null>(null)
  const chosenRoom = rooms?.find(room => room.id === selectedRoom)
  const [importPreview, setImportPreview] = useState<FloorPlanImport | null>(null)
  const [includeDoors, setIncludeDoors] = useState(false)
  const [includeWindows, setIncludeWindows] = useState(false)
  const [narrowOpenings, setNarrowOpenings] = useState(false)
  const [adaptiveDoorWidths, setAdaptiveDoorWidths] = useState(false)
  const [cleanGeometry, setCleanGeometry] = useState(false)
  const [strictOpenings, setStrictOpenings] = useState(false)
  const [importError, setImportError] = useState('')
  const [importBusy, setImportBusy] = useState(false)
  const importRevision = useRef(0)
  const level = useLayout(activeLevel)
  useEffect(() => {
    importRevision.current++
    setImportPreview(null); setImportError(''); setImportBusy(false)
    return () => { importRevision.current++ }
  }, [rooms, wallMask, plan.image, plan.width, plan.x, plan.z, plan.rotation, level?.id, includeDoors, includeWindows, narrowOpenings, adaptiveDoorWidths, cleanGeometry, strictOpenings])

  async function previewImport() {
    if (!rooms?.length || !wallMask) return
    const revision = ++importRevision.current
    setImportBusy(true); setImportError(''); setImportPreview(null)
    try {
      const mask = await readOpeningMask(wallMask)
      if (revision === importRevision.current) setImportPreview(buildFloorPlanImport(plan, rooms, mask, {doors:includeDoors,windows:includeWindows,narrowOpenings,adaptiveDoorWidths,cleanGeometry,strictOpenings}))
    } catch (error) {
      if (revision === importRevision.current) setImportError(error instanceof Error ? error.message : String(error))
    } finally {
      if (revision === importRevision.current) setImportBusy(false)
    }
  }

  function commitImport() {
    if (!importPreview) return
    const state = useLayout.getState(), target = activeLevel(state)
    if (!state.layout || !target || target.id !== level?.id || target.rooms.length || target.items.length) {
      setImportError(t('Generate into an empty level to protect existing rooms and items.')); return
    }
    state.setLayout({ ...state.layout, levels: state.layout.levels.map(l => l.id === target.id ? { ...l, rooms: importPreview.rooms, items: importPreview.items } : l) }, state.unplaced)
    state.setLevel(target.id)
    state.setMode('edit')
    onClose()
  }

  function clearCorrections() {
    setHistory([]); setEdits([]); setRoomEdits(false); setTool('select')
    setMergeTarget(null); setDraft(null); stroke.current = null
    setPreviewZoom(1)
    setToolsOpen(true); setActionsOpen(false)
  }

  // Reference replacement or recalibration invalidates image coordinates.
  useEffect(() => {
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
    setToolsOpen(true); setActionsOpen(true)
  }

  function changeRooms(next: DetectedRoom[]) {
    remember(); setRooms(next); setRoomEdits(true)
  }

  function point(event: PointerEvent<SVGSVGElement>) {
    const box = event.currentTarget.getBoundingClientRect()
    return { x: Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)),
      y: Math.max(0, Math.min(1, (event.clientY - box.top) / box.height)) }
  }

  function finishPoint(edit: BoundaryEdit, event: PointerEvent<SVGSVGElement>) {
    const to = point(event)
    const box = event.currentTarget.getBoundingClientRect()
    if (snap) {
      if (Math.abs((to.x - edit.from.x) * box.width) >= Math.abs((to.y - edit.from.y) * box.height)) to.y = edit.from.y
      else to.x = edit.from.x
    }
    return { ...edit, to }
  }

  function applyBoundary(edit: BoundaryEdit) {
    if (!activeOptions || rooms === null) return
    if (roomEdits && !window.confirm(t('Redetecting boundaries will reset room names, groups and exclusions. Continue? You can undo this change.'))) return
    const next = [...edits, edit]
    const result = detectFloorPlan(plan, activeOptions, next)
    remember(); setEdits(next); setRooms(result.rooms); setWallMask(result.wallMask)
    setRoomEdits(false); setSelectedRoom(null); setMergeTarget(null)
  }

  const image = useMemo(
    () => plan.image.toDataURL('image/png'),
    [plan.image],
  )

  return (
    <div className="grid gap-3 rounded-xl border border-line p-3">

      <div className="text-sm font-semibold">
        {t('Floor plan detection')}
      </div>

      <details open={settingsOpen} onToggle={event => setSettingsOpen(event.currentTarget.open)} className="rounded-lg border border-line p-2 text-xs">
      <summary className="cursor-pointer font-semibold">{t('Detection settings')} · {t(preset === 'simple' ? 'Simple architectural' : preset === 'colored' ? 'Colored architectural' : preset === 'blueprint' ? 'Architectural blueprint' : preset === 'hatched' ? 'Hatched architectural blueprint' : preset === 'furnished' ? 'Photorealistic furnished' : 'Detailed black and white')}</summary>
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
     onClick={() => {
  if ((edits.length || roomEdits) && !window.confirm(t('Detecting again discards manual corrections. Continue?'))) return
  const result = detectFloorPlan(plan, options)

  setRooms(result.rooms)
  setWallMask(result.wallMask)
  setSelectedRoom(null)
  clearCorrections()
  setActiveOptions({ ...options })
  setSettingsOpen(false)
}}
        className="w-full rounded-lg bg-indigo-600 px-3 py-2.5
          text-sm font-medium text-white hover:bg-indigo-500"
      >
        {t('Detect rooms')}
      </button>

      {rooms !== null && activeOptions !== null && (
        <div className="grid gap-2 rounded-lg border border-line p-2 text-xs">
          <div className="flex items-center justify-between">
            <button type="button" aria-expanded={toolsOpen} onClick={() => setToolsOpen(!toolsOpen)} className="flex-1 text-left font-semibold">{toolsOpen ? '▾' : '▸'} {t('Manual corrections')}</button>
            <button type="button" disabled={!history.length} onClick={undo}
              className="rounded border border-line px-2 py-1 disabled:opacity-40">{t('Undo')}</button>
          </div>
          {toolsOpen && <>
          <div className="grid grid-cols-3 gap-1">
            {(['select', 'wall', 'door', 'window', 'virtual', 'erase'] as const).map(value => (
              <button key={value} type="button" aria-pressed={tool === value}
                onClick={() => { setTool(value); if (value !== 'select') setShowWalls(true) }}
                className={`rounded border p-2 ${tool === value ? 'border-indigo-400 bg-indigo-500/20' : 'border-line'}`}>
                {value === 'select' ? t('Select room') : value === 'wall' ? t('Add wall') : value === 'door' ? t('Add door') : value === 'window' ? t('Add window') : value === 'virtual' ? t('Virtual boundary') : t('Erase')}
              </button>
            ))}
          </div>
          {tool === 'virtual' && <p className="text-xs text-teal-400">{t('Draw across the entire shared boundary, overlapping walls at both ends. Rooms stay separate but no physical wall is generated.')}</p>}
          {tool !== 'select' && <details className="rounded border border-line p-2">
            <summary className="cursor-pointer">{t('Brush settings')} · {(thicknessM * 100).toFixed(0)} cm</summary>
            <div className="mt-2 grid gap-2">
            <label className="grid gap-1">
              <span>{t('Correction width')}: {(thicknessM * 100).toFixed(0)} cm</span>
              <input type="range" min={0.05} max={1} step={0.05} value={thicknessM}
                onChange={event => setThicknessM(Number(event.target.value))} />
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={snap} onChange={event => setSnap(event.target.checked)} />
              {t('Snap to horizontal or vertical')}
            </label>
            <p className="opacity-70">{t('Drag across the preview to draw or erase a boundary. Rooms are recalculated automatically. Overlap existing walls at both ends to split a room; erase a shared wall to physically join rooms. A door or window still separates rooms.')}</p>
            </div>
          </details>}
          {tool === 'select' && (
            <details ref={roomActions} open={actionsOpen} onToggle={event => setActionsOpen(event.currentTarget.open)} className="rounded-lg border border-indigo-400/50 p-2">
              <summary className="cursor-pointer font-semibold">{t('Room actions')} · {t('Rename')} / {t('Merge rooms')} / {t('Exclude')}</summary>
              <div className="mt-2 grid gap-2">
              <label className="grid gap-1">
                <span className="font-semibold">{t('Room actions')}</span>
                <select aria-label={t('Selected room')} value={selectedRoom ?? ''}
                  onChange={event => { setSelectedRoom(event.target.value ? Number(event.target.value) : null); setMergeTarget(null) }}
                  className="w-full rounded border border-line bg-card p-2">
                  <option value="">{t('Choose a room or click the preview')}</option>
                  {rooms.map(room => <option key={room.id} value={room.id}>{room.name || `${t('Room')} ${room.id}`} · {room.area.toFixed(2)} m²</option>)}
                </select>
              </label>
              <form className="flex gap-1" key={`${chosenRoom?.id ?? ''}:${chosenRoom?.name || ''}`} onSubmit={event => {
                event.preventDefault()
                if (!chosenRoom) return
                const name = String(new FormData(event.currentTarget).get('roomName') || '').trim()
                if (name !== (chosenRoom.name || '')) changeRooms(rooms.map(room => room.id === chosenRoom.id ? { ...room, name: name || undefined } : room))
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
                  {rooms.filter(room => room.id !== chosenRoom?.id).map(room => <option key={room.id} value={room.id}>{room.name || `${t('Room')} ${room.id}`}</option>)}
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
          )}
          </>}
          <label className="grid gap-1">
            <span>{t('Preview zoom')}: {Math.round(previewZoom * 100)}%</span>
            <input type="range" min={1} max={3} step={0.25} value={previewZoom} onChange={event => setPreviewZoom(Number(event.target.value))} />
          </label>
          {(edits.length > 0 || roomEdits) && <span className="text-indigo-300">{t('Manual corrections applied')}</span>}
        </div>
      )}

      {/* Detection preview */}
      <div className="max-h-[65vh] overflow-auto rounded-lg">
      <div className="relative" style={{ width: `${previewZoom * 100}%` }}>

        <img
          src={image}
          alt={t('Reference floor plan')}
          className="block w-full"
          draggable={false}
        />
       {showWalls && wallMask && (
<img
    src={wallMask}
    alt=""
    aria-hidden="true"
    className="pointer-events-none absolute inset-0 h-full w-full"
    draggable={false}
  />
)}
        <svg
          className={`absolute inset-0 h-full w-full ${rooms === null ? 'pointer-events-none' : tool === 'select' ? 'cursor-pointer' : 'cursor-crosshair touch-none'}`}
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
          onPointerDown={event => {
            if (tool === 'select' || rooms === null || !activeOptions || event.button !== 0) return
            event.preventDefault()
            const from = point(event)
            const edit = { tool, from, to: from, thicknessM }
            stroke.current = edit; setDraft(edit)
            event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onPointerMove={event => {
            if (stroke.current) setDraft(finishPoint(stroke.current, event))
          }}
          onPointerUp={event => {
            if (!stroke.current) return
            const edit = finishPoint(stroke.current, event)
            stroke.current = null; setDraft(null)
            if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
            applyBoundary(edit)
          }}
          onPointerCancel={() => { stroke.current = null; setDraft(null) }}
          onLostPointerCapture={() => { stroke.current = null; setDraft(null) }}
        >
        {rooms !== null && tool !== 'select' && <rect width="1000" height="1000" fill="transparent" />}
        {rooms?.map(room => {
  const selected = selectedRoom === room.id

  const dimmed =
    selectedRoom !== null && !selected

  return (
    <g key={room.id}>
      <path
        d={room.regionPath}
        onClick={() => { if (tool === 'select') selectRoom(room.id) }}
        fill={selected ? '#6366f1' : '#22c55e'}
        fillOpacity={
          selected ? 0.45 : dimmed ? 0.06 : 0.25
        }
        shapeRendering="crispEdges"
      />

      <text
        pointerEvents="none"
        x={room.labelX * 1000}
        y={room.labelY * 1000}
        textAnchor="middle"
        dominantBaseline="middle"
        fontSize={selected ? 40 : 32}
        fontWeight="bold"
        fill={selected ? '#4338ca' : '#15803d'}
        opacity={dimmed ? 0.25 : 1}
      >
        {room.id}
      </text>
    </g>
  )
})}
          {draft && <line pointerEvents="none"
            x1={draft.from.x * 1000} y1={draft.from.y * 1000}
            x2={draft.to.x * 1000} y2={draft.to.y * 1000}
            stroke={correctionColors[draft.tool]}
            strokeWidth={Math.max(2, draft.thicknessM / plan.width * 1000)}
            strokeLinecap="round" strokeOpacity={0.8} strokeDasharray={draft.tool === 'erase' ? '8 4' : undefined} />}
        </svg>
      </div>
      </div>

            {rooms !== null && (
        <>
      <label className="flex cursor-pointer items-center gap-2 text-xs">
  <input
    type="checkbox"
    checked={showWalls}
    onChange={event => setShowWalls(event.target.checked)}
  />

  {t('Show detected walls')}
</label>
{showWalls && (
  <details className="rounded-lg border border-line p-2 text-xs">
  <summary className="cursor-pointer">{t('Overlay legend')}</summary>
  <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
    <div className="flex items-center gap-2">
      <span className="h-3 w-3 rounded bg-red-500" />
      {t('Detected walls')}
    </div>

    <div className="flex items-center gap-2">
      <span className="h-3 w-3 rounded bg-blue-500" />
      {t('Inferred windows')}
    </div>

    <div className="flex items-center gap-2">
      <span className="h-3 w-3 rounded bg-orange-500" />
      {t('Inferred doorways')}
    </div>

    <div className="flex items-center gap-2">
      <span className="h-3 w-3 rounded bg-green-500" />
      {t('Detected rooms')}
    </div>

    <div className="flex items-center gap-2">
        <span className="h-3 w-3 rounded bg-purple-500" />
      {t('Repaired wall gaps')}
    </div>
    <div className="flex items-center gap-2"><span className="h-3 w-3 rounded bg-teal-500" />{t('Virtual boundaries')}</div>
  </div>
  </details>
)}
          <details className="rounded-lg border border-line p-2 text-xs">
          <summary className="cursor-pointer font-semibold">
            {t('Detected rooms')}: {rooms.length}
          </summary>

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
                    {room.name || `${t('Room')} ${room.id}`}
                  </span>

                  <span>
                    {room.area.toFixed(2)} m²
                  </span>
                </div>

                <div className="mt-1 opacity-80">
                  {room.widthM.toFixed(2)} ×{' '}
                  {room.depthM.toFixed(2)} m
                </div>
              </button>
            ))}
          </div>
          </details>
          {rooms.length > 0 && <div className="grid gap-2 rounded-lg border border-indigo-400/50 p-2 text-xs">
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
              <svg viewBox={`0 0 1000 ${1000/plan.aspect}`} className="w-full rounded bg-white" aria-label={t('Generated room geometry preview')}>
                {importPreview.rooms.flatMap(room => [room, ...(room.parts ?? [])].map((r,i) => {
                  const a = plan.rotation * Math.PI / 180, c = Math.cos(a), s = Math.sin(a)
                  const uv = (x:number,z:number) => [(c*(x-plan.x)-s*(z-plan.z))/plan.width*1000+500,(s*(x-plan.x)+c*(z-plan.z))/plan.width*1000+500/plan.aspect]
                  const corners = [uv(r.x,r.z),uv(r.x+r.w,r.z),uv(r.x+r.w,r.z+r.d),uv(r.x,r.z+r.d)]
                  return <polygon key={`${room.id}:${i}`} points={corners.map(p=>p.join(',')).join(' ')} fill="#a7dfbf" />
                }))}
                {importPreview.rooms.flatMap(room=>wallRuns(room,importPreview.rooms).map((r,i)=>{
                  const a=plan.rotation*Math.PI/180,c=Math.cos(a),s=Math.sin(a)
                  const uv=(x:number,z:number)=>[(c*(x-plan.x)-s*(z-plan.z))/plan.width*1000+500,(s*(x-plan.x)+c*(z-plan.z))/plan.width*1000+500/plan.aspect]
                  const p=r.horizontal?uv(r.a0,r.line):uv(r.line,r.a0),q=r.horizontal?uv(r.a1,r.line):uv(r.line,r.a1)
                  return <line key={`${room.id}:wall:${i}`} x1={p[0]} y1={p[1]} x2={q[0]} y2={q[1]} stroke="#15803d" strokeWidth="2" />
                }))}
                {importPreview.rooms.flatMap(room=>wallRuns(room,importPreview.rooms,'open',true).filter(r=>r.neighbor).map((r,i)=>{
                  const a=plan.rotation*Math.PI/180,c=Math.cos(a),s=Math.sin(a)
                  const uv=(x:number,z:number)=>[(c*(x-plan.x)-s*(z-plan.z))/plan.width*1000+500,(s*(x-plan.x)+c*(z-plan.z))/plan.width*1000+500/plan.aspect]
                  const p=r.horizontal?uv(r.a0,r.line):uv(r.line,r.a0),q=r.horizontal?uv(r.a1,r.line):uv(r.line,r.a1)
                  return <line key={`${room.id}:virtual:${i}`} x1={p[0]} y1={p[1]} x2={q[0]} y2={q[1]} stroke="#0d9488" strokeWidth="3" strokeDasharray="8 5" />
                }))}
                {importPreview.items.map(it => {
                  const a=plan.rotation*Math.PI/180,c=Math.cos(a),s=Math.sin(a), width=it.kind==='window'?(it.len??1.2):(it.len??1)
                  const cx=it.x-Math.sin(it.rot)*.21,cz=it.z-Math.cos(it.rot)*.21
                  const uv=(x:number,z:number)=>[(c*(x-plan.x)-s*(z-plan.z))/plan.width*1000+500,(s*(x-plan.x)+c*(z-plan.z))/plan.width*1000+500/plan.aspect]
                  const p=uv(cx-Math.cos(it.rot)*width/2,cz+Math.sin(it.rot)*width/2),q=uv(cx+Math.cos(it.rot)*width/2,cz-Math.sin(it.rot)*width/2)
                  return <line key={it.id} x1={p[0]} y1={p[1]} x2={q[0]} y2={q[1]} stroke={it.kind==='door'?'#f97316':'#3b82f6'} strokeWidth="5" />
                })}
              </svg>
              <p>{importPreview.rooms.length} {t('rooms')} · {importPreview.items.filter(i=>i.kind==='door'&&i.variant!=='opening').length} {t('doors')} · {importPreview.items.filter(i=>i.kind==='window').length} {t('windows')} · {importPreview.items.filter(i=>i.kind==='door'&&i.variant==='opening').length} {t('doorless openings')}</p>
              <p className="opacity-80">{t('Uses native 2.6 m walls. Review the generated geometry in the editor.')}{includeDoors && ` ${t('Standard doors are 1 m wide; narrower doors are optional. Adjust up to 1.2 m in the editor.')}`}</p>
              {!!importPreview.virtualBoundaries && <p className="text-teal-400">{importPreview.virtualBoundaries} {t('virtual room boundaries')}</p>}
              {importPreview.unresolvedVirtualBoundary && <p className="text-orange-400">{t('Some virtual boundaries were not matched to a complete shared wall. Review the geometry before generation.')}</p>}
              <p className="opacity-70">{t('Grouped regions retain their shared room name. Use Erase before generation if a physical partition should be removed.')}</p>
              {importPreview.skippedOpenings > 0 && <p className="text-orange-400">{importPreview.skippedOpenings} {t('detected opening candidates rejected. Some may be false detections; review the reference image.')}</p>}
              {!!importPreview.filteredOpenings && <p className="opacity-70">{importPreview.filteredOpenings} {t('ambiguous opening candidates filtered by stricter validation.')}</p>}
              <button type="button" onClick={commitImport} className="rounded-lg bg-indigo-600 p-3 font-semibold text-white">{t('Generate 3D floor plan')}</button>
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
          if ((edits.length || roomEdits) && !window.confirm(t('Corrections are temporary and will be lost when closing. Close anyway?'))) return
          onClose()
        }}
        className="rounded-lg border border-line p-2 text-xs"
      >
        {t('Close')}
      </button>

    </div>
  )
}
