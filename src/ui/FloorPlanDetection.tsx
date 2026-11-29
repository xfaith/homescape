import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { t } from '@/i18n'
import { detectFloorPlan, inferredSpaceType, mergeDetectedRooms, type BoundaryEdit, type DetectedRoom } from '@/model/floorPlanDetection'
import { createFloorPlanEditorSession, useFloorPlanEditor, type FloorPlanEditorSession } from '@/model/floorPlanEditor'
import { remembered, reviewTasks, undone, withDetection, type PlanArea, type ReviewTask } from '@/model/floorPlanGuide'
import { buildFloorPlanImport, countOpeningCandidates, readOpeningMask, type FloorPlanImport, type OpeningCandidateCounts } from '@/model/floorPlanImport'
import { updateGeneratedDoor, validateFloorPlanImport } from '@/model/floorPlanReview'
import { activeLevel, useLayout } from '@/model/layoutStore'
import { useReferencePlan, type ReferencePlan } from '@/model/referencePlan'
import { useView } from '@/scene/camera'
import { kick, markShadows } from '@/scene/frame'
import { FloorPlanDetectStep } from './FloorPlanDetectStep'
import { openStep } from './useFloorPlanGuide'
import { FloorPlanReviewStep } from './FloorPlanReviewStep'
import { RoomActions, type RoomChanges } from './FloorPlanRoomActions'
import { FloorPlanWorkspace } from './FloorPlanWorkspace'
import { GeneratedFloorPlanPreview } from './GeneratedFloorPlanPreview'

const NEW_SESSION = createFloorPlanEditorSession()

interface Props {
  sessionKey: string
  plan: ReferencePlan
  /** The plan's image as a data URL */
  image: string
}

/** Detect and Review steps: runs detection, changes the correction session and shows the large 2D surfaces */
export function FloorPlanDetection({ sessionKey, plan, image }: Props) {
  // The session lives in its store only, so leaving this panel, a new scale or a reload never has a second copy to lose
  const session = useFloorPlanEditor(s => s.sessions[sessionKey]) ?? NEW_SESSION
  const current = useCallback((): FloorPlanEditorSession => useFloorPlanEditor.getState().sessions[sessionKey] ?? NEW_SESSION, [sessionKey])
  const save = useCallback((patch: Partial<FloorPlanEditorSession>) => useFloorPlanEditor.getState().save(sessionKey, patch), [sessionKey])
  const level = useLayout(activeLevel)
  const { rooms, wallMask, selectedRoom, includeDoors, includeWindows, narrowOpenings, adaptiveDoorWidths, cleanGeometry, strictOpenings } = session

  const [detecting, setDetecting] = useState(false)
  const [detectError, setDetectError] = useState('')
  const [merging, setMerging] = useState<number | null>(null)
  const [focus, setFocus] = useState<{ area: PlanArea } | null>(null)
  const [candidates, setCandidates] = useState<{ mask: string; counts: OpeningCandidateCounts } | null>(null)
  const [preview, setPreview] = useState<FloorPlanImport | null>(null)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null)
  const [importError, setImportError] = useState('')
  const [importBusy, setImportBusy] = useState(false)
  const importRevision = useRef(0)
  const mounted = useRef(true)

  const surface = plan.open && (plan.step === 'detect' || plan.step === 'review')
  const chosen = rooms?.find(room => room.id === selectedRoom) ?? null
  // Counts belong to the exact mask they were read from; a slower earlier read never replaces them
  const counts = candidates?.mask === wallMask ? candidates.counts : null
  const selectedDoor = preview?.items.find(item => item.id === selectedItemId && item.kind === 'door') ?? null
  const issues = preview ? validateFloorPlanImport(preview) : []

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  // Only a surface that is really on screen hides the 3D toolbars and blocks 3D shortcuts (App.tsx). Switching floor or
  // home unmounts this panel, which releases it even though the plan remembers that its surface was open.
  useEffect(() => {
    if (!surface) return
    useFloorPlanEditor.getState().setActiveWorkspace(sessionKey)
    return () => {
      if (useFloorPlanEditor.getState().activeWorkspace === sessionKey) useFloorPlanEditor.getState().setActiveWorkspace(null)
    }
  }, [surface, sessionKey])

  useEffect(() => {
    importRevision.current++
    // The preview is derived from every dependency below. Clear it in one step, so geometry from before a change can
    // never be generated.
    // oxlint-disable-next-line react/set-state-in-effect
    setPreview(null); setPreviewOpen(false); setSelectedItemId(null); setImportError(''); setImportBusy(false)
  }, [rooms, wallMask, plan.image, plan.width, plan.aspect, plan.x, plan.z, plan.rotation, level?.id, includeDoors, includeWindows, narrowOpenings, adaptiveDoorWidths, cleanGeometry, strictOpenings])

  useEffect(() => {
    if (!wallMask) return
    let cancelled = false
    void readOpeningMask(wallMask).then(
      mask => { if (!cancelled) setCandidates({ mask: wallMask, counts: countOpeningCandidates(mask) }) },
      () => { if (!cancelled) setCandidates(null) },
    )
    return () => { cancelled = true }
  }, [wallMask])

  // ---- Detection

  /**
   * Detects with the current settings and carries the room edits over, as one undo step. Nothing is replaced until it
   * worked. `fresh` starts over without the corrections; `edits` are the painted corrections to use.
   */
  async function detect({ edits, fresh = false, settings = current().options, keepIfEmpty = true }: { edits: BoundaryEdit[]; fresh?: boolean; settings?: FloorPlanEditorSession['options']; keepIfEmpty?: boolean }) {
    if (detecting) return
    setDetecting(true); setDetectError('')
    try {
      // Detection runs on the main thread: let the browser paint the busy state first
      await new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)))
      const now = useReferencePlan.getState().plans[sessionKey]
      // Another image, crop or floor meanwhile: these edits belong to a different picture
      if (!mounted.current || now?.id !== plan.id || now.revision !== plan.revision) return
      const result = detectFloorPlan(now, settings, edits)
      const before = current()
      if (keepIfEmpty && !result.rooms.length && before.rooms?.length) {
        setDetectError(t('No rooms were found with these settings, so your previous result was kept. Change the settings and try again.'))
        return
      }
      const used = { edits, options: { ...settings }, scale: { width: now.width, aspect: now.aspect } }
      save(fresh ? { ...withDetection({ ...before, rooms: null, excluded: [] }, result, used), history: remembered(before), roomEdits: false } : withDetection(before, result, used))
      setMerging(null)
    } catch (error) {
      setDetectError(t('Room detection failed: {reason}', { reason: error instanceof Error ? error.message : String(error) }))
    } finally {
      setDetecting(false)
    }
  }

  function applyBoundary(edit: BoundaryEdit) {
    const { activeOptions, edits, options } = current()
    // A stroke is applied to the result on screen, with its own settings; an erased plan may well have no rooms
    void detect({ edits: [...edits, edit], settings: activeOptions ?? options, keepIfEmpty: false })
  }

  function undo() {
    const patch = undone(current())
    if (!patch || detecting) return
    save(patch)
    setMerging(null)
  }

  // ---- Rooms

  const changeRooms = (change: (rooms: DetectedRoom[]) => DetectedRoom[], more: Partial<FloorPlanEditorSession> = {}) => {
    const before = current()
    if (before.rooms) save({ rooms: change(before.rooms), history: remembered(before), roomEdits: true, ...more })
  }
  const changeRoom = (id: number, change: (room: DetectedRoom) => DetectedRoom) => changeRooms(all => all.map(room => room.id === id ? { ...change(room), unclear: undefined } : room))

  const changes: RoomChanges = {
    rename: (id, name) => changeRoom(id, room => {
      const inferred = inferredSpaceType(name)
      return { ...room, name: name || undefined, ...(!room.spaceType && inferred !== 'indoor' ? { spaceType: inferred, typeSet: true } : {}) }
    }),
    setType: (id, spaceType) => changeRoom(id, room => ({ ...room, spaceType, typeSet: true })),
    confirm: id => changeRoom(id, room => room),
    exclude: id => {
      const room = current().rooms?.find(entry => entry.id === id)
      if (room) changeRooms(all => all.filter(entry => entry.id !== id), { excluded: [...current().excluded, room], selectedRoom: null })
      setMerging(null)
    },
    setMerging,
  }

  function restoreExcluded() {
    const { excluded } = current()
    changeRooms(all => {
      let id = Math.max(0, ...all.map(room => room.id))
      return [...all, ...excluded.map(room => ({ ...room, id: ++id }))].sort((a, b) => b.area - a.area)
    }, { excluded: [] })
  }

  function selectRoom(id: number) {
    const first = merging === null ? null : current().rooms?.find(room => room.id === merging)
    const second = current().rooms?.find(room => room.id === id)
    if (first && second && first !== second) {
      changeRooms(all => all.filter(room => room.id !== second.id).map(room => room.id === first.id ? { ...mergeDetectedRooms(room, second), unclear: undefined } : room), { selectedRoom: first.id })
      setMerging(null)
      return
    }
    setMerging(null)
    save({ selectedRoom: current().selectedRoom === id ? null : id })
  }

  function showTask(task: ReviewTask) {
    setPreviewOpen(false)
    openStep(sessionKey, 'review')
    save({ tool: 'select', ...('room' in task ? { selectedRoom: task.room } : {}) })
    setFocus({ area: task.area })
  }

  // ---- Generation

  async function makePreview() {
    if (!rooms?.length || !wallMask) return
    const revision = ++importRevision.current
    setImportBusy(true); setImportError(''); setPreview(null)
    try {
      const mask = await readOpeningMask(wallMask)
      if (revision !== importRevision.current) return
      setPreview(buildFloorPlanImport(plan, rooms, mask, { doors: includeDoors, windows: includeWindows, narrowOpenings, adaptiveDoorWidths, cleanGeometry, strictOpenings }))
      setSelectedItemId(null)
      setPreviewOpen(true)
      openStep(sessionKey, 'review')
    } catch (error) {
      if (revision === importRevision.current) setImportError(error instanceof Error ? error.message : String(error))
    } finally {
      if (revision === importRevision.current) setImportBusy(false)
    }
  }

  function generate() {
    if (!preview) return
    if (issues.some(issue => issue.severity === 'error')) {
      setImportError(t('Resolve the readiness errors before generating the floor plan.'))
      return
    }
    const state = useLayout.getState(), target = activeLevel(state)
    if (!state.layout || !target || target.id !== level?.id || target.rooms.length || target.items.length) {
      setImportError(t('Generate into an empty level to protect existing rooms and items.'))
      return
    }
    state.setLayout({ ...state.layout, levels: state.layout.levels.map(l => l.id === target.id ? { ...l, rooms: preview.rooms, items: preview.items } : l) }, state.unplaced)
    state.setLevel(target.id)
    state.setMode('edit')
    useReferencePlan.getState().update(sessionKey, { visible: false, open: false })
    useView.getState().setPlan(false)
    setPreview(null)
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

  const editDoor = (patch: Parameters<typeof updateGeneratedDoor>[2]) => {
    if (!preview || !selectedDoor) return
    const result = updateGeneratedDoor(preview, selectedDoor.id, patch)
    setImportError(result.ok ? '' : result.reason)
    if (result.ok) setPreview(result.preview)
  }

  const actions = chosen && <RoomActions room={chosen} canMerge={(rooms?.length ?? 0) > 1} merging={merging === chosen.id} changes={changes} />

  return (
    <>
      {surface && !(previewOpen && preview) && createPortal(<FloorPlanWorkspace
        plan={plan}
        image={image}
        wallMask={wallMask}
        rooms={rooms}
        selectedRoom={selectedRoom}
        tool={session.tool}
        thicknessM={session.thicknessM}
        snap={session.snap}
        showWalls={session.showWalls}
        canUndo={session.history.length > 0}
        busy={detecting}
        focus={focus}
        actions={actions}
        onTool={tool => save({ tool, ...(tool === 'select' ? {} : { showWalls: true }) })}
        onThicknessM={thicknessM => save({ thicknessM })}
        onSnap={snap => save({ snap })}
        onShowWalls={showWalls => save({ showWalls })}
        onSelectRoom={selectRoom}
        onBoundary={applyBoundary}
        onUndo={undo}
        onReturn={() => useReferencePlan.getState().update(sessionKey, { open: false })}
      />, document.body)}
      {surface && previewOpen && preview && createPortal(
        <GeneratedFloorPlanPreview plan={plan} image={image} wallMask={wallMask} preview={preview} selectedItemId={selectedItemId} onSelectItem={setSelectedItemId} onClose={() => setPreviewOpen(false)} />,
        document.body,
      )}
      {plan.step === 'detect' && <FloorPlanDetectStep
        plan={plan}
        session={session}
        counts={counts}
        busy={detecting}
        error={detectError}
        onChange={save}
        onDetect={fresh => {
          openStep(sessionKey, 'detect')
          void detect({ edits: fresh ? [] : current().edits, fresh })
        }}
        onReview={() => openStep(sessionKey, 'review')}
      />}
      {plan.step === 'review' && <FloorPlanReviewStep
        planKey={sessionKey}
        plan={plan}
        session={session}
        tasks={reviewTasks(session, preview)}
        actions={actions}
        preview={preview}
        issues={issues}
        busy={importBusy}
        error={importError}
        selectedDoor={selectedDoor}
        selectedItemId={selectedItemId}
        onChange={save}
        onTask={showTask}
        onSelectRoom={selectRoom}
        onRestoreExcluded={restoreExcluded}
        onPreview={() => void makePreview()}
        onExpandPreview={() => { openStep(sessionKey, 'review'); setPreviewOpen(true) }}
        onCancelPreview={() => setPreview(null)}
        onSelectItem={setSelectedItemId}
        onEditDoor={editDoor}
        onGenerate={generate}
      />}
    </>
  )
}
