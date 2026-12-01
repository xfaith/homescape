import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { t } from '@/i18n'
import { useHa } from '@/ha/store'
import type { HaArea } from '@/ha/types'
import { streetFloors } from '@/model/apartment'
import { linkAreas } from '@/model/floorPlanAreas'
import { rankDetections } from '@/model/floorPlanAuto'
import { DETECTION_PRESETS, finishDetection, mergeDetectedRooms, readDetectionInput, type BoundaryEdit, type DetectedRoom, type DetectionOptions, type DetectionPreset, type DetectionResult } from '@/model/floorPlanDetection'
import { detectRooms, isAbort } from '@/model/floorPlanDetector'
import { doorSymbolReader } from '@/model/floorPlanDoors'
import type { Point2 } from '@/model/floorPlanCoordinates'
import { createFloorPlanEditorSession, useFloorPlanEditor, type FloorPlanEditorSession } from '@/model/floorPlanEditor'
import { closingEdit, explainArea, type AreaAnswer, type PlanGap } from '@/model/floorPlanGaps'
import { imageOptions, redone, remembered, reviewTasks, undone, withDetection, type PlanArea, type ReviewTask } from '@/model/floorPlanGuide'
import { buildFloorPlanImport, countOpeningCandidates, readOpeningMask, type FloorPlanImport, type OpeningCandidateCounts } from '@/model/floorPlanImport'
import { imageBackground } from '@/model/floorPlanPolarity'
import { updateGeneratedDoor, validateFloorPlanImport } from '@/model/floorPlanReview'
import { suggestItems, toggleSuggestion, turnSuggestion } from '@/model/floorPlanSuggestions'
import { colorDistance, hexToRgb, MIN_CONTRAST, pickWallColor } from '@/model/floorPlanWallColor'
import { activeLevel, useLayout } from '@/model/layoutStore'
import { useReferencePlan, type ReferencePlan } from '@/model/referencePlan'
import { errorText } from '@/model/userError'
import { useView } from '@/scene/camera'
import { kick, markShadows } from '@/scene/frame'
import { FloorPlanAreaAnswer } from './FloorPlanAreaAnswer'
import { FloorPlanDetectStep } from './FloorPlanDetectStep'
import { roomLabel } from './floorPlanLabels'
import { openStep } from './useFloorPlanGuide'
import { FloorPlanReviewStep } from './FloorPlanReviewStep'
import { RoomActions, type RoomChanges } from './FloorPlanRoomActions'
import { FloorPlanWorkspace } from './FloorPlanWorkspace'
import { GeneratedFloorPlanPreview } from './GeneratedFloorPlanPreview'
import { PlanTypeChoices } from './PlanTypeChoices'

/** A painted stroke at least this thick closes a gap reliably (m) */
const MIN_CLOSING = 0.1

const NEW_SESSION = createFloorPlanEditorSession()
const NO_AREAS: HaArea[] = []

/** Results of the automatic plan type, with everything they were made from */
interface Choices {
  results: { preset: DetectionPreset; options: DetectionOptions; result: DetectionResult }[]
  edits: BoundaryEdit[]
  fresh: boolean
  plan: ReferencePlan
}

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
  const levels = useLayout(s => s.layout?.levels)
  const aboveStreet = useLayout(s => streetFloors(s.layout, activeLevel(s)) > 0)
  const areas = useHa(s => s.registry?.areas) ?? NO_AREAS
  const live = useHa(s => s.source?.kind === 'live')
  const { rooms, wallMask, selectedRoom, includeDoors, includeWindows, narrowOpenings, adaptiveDoorWidths, cleanGeometry, strictOpenings } = session

  const [detecting, setDetecting] = useState(false)
  const [detectError, setDetectError] = useState('')
  /** The next click on the plan picks the wall color; 'background' after a click beside the walls */
  const [picking, setPicking] = useState<'off' | 'on' | 'background'>('off')
  const [merging, setMerging] = useState<number | null>(null)
  const [focus, setFocus] = useState<{ area: PlanArea; plain?: boolean } | null>(null)
  /** The place the user asked about, on the image it was clicked on */
  const [asked, setAsked] = useState<{ point: Point2; image: HTMLCanvasElement } | null>(null)
  /** The answer, with what it was found from: it is only shown for exactly that */
  const [explained, setExplained] = useState<{ asked: { point: Point2 }; mask: string; rooms: DetectedRoom[]; aspect: number; answer: AreaAnswer } | null>(null)
  const [candidates, setCandidates] = useState<{ mask: string; counts: OpeningCandidateCounts } | null>(null)
  const [preview, setPreview] = useState<FloorPlanImport | null>(null)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null)
  const [importError, setImportError] = useState('')
  const [importBusy, setImportBusy] = useState(false)
  const importRevision = useRef(0)
  const running = useRef<AbortController | null>(null)
  const [choices, setChoices] = useState<Choices | null>(null)
  const [shownIndex, setShownIndex] = useState(0)

  const surface = plan.open && (plan.step === 'detect' || plan.step === 'review')
  const chosen = rooms?.find(room => room.id === selectedRoom) ?? null
  // Counts belong to the exact mask they were read from; a slower earlier read never replaces them
  const counts = candidates?.mask === wallMask ? candidates.counts : null
  // Choices are only offered for the image, scale and painted corrections they were made from
  const shownChoices = choices && !detecting && session.autoType && choices.plan.revision === plan.revision && choices.plan.width === plan.width && choices.plan.aspect === plan.aspect
    && choices.results[0].options.wallColor === session.options.wallColor && choices.results[0].options.wallHex === session.options.wallHex && (choices.fresh || choices.edits === session.edits) ? choices : null
  const candidate = plan.step === 'detect' ? shownChoices?.results[shownIndex]?.result : undefined
  const selectedDoor = preview?.items.find(item => item.id === selectedItemId && item.kind === 'door') ?? null
  const issues = preview ? validateFloorPlanImport(preview) : []

  // Which area every room gets, found again when a name, a choice or the connection changes
  const { links, owners, areaNames } = useMemo(() => {
    const owners = new Map((levels ?? []).flatMap(entry => entry.rooms).flatMap(room => room.areaId ? [[room.areaId, room.name] as const] : []))
    const links = linkAreas(rooms ?? [], areas, new Set(owners.keys()), live)
    for (const room of rooms ?? []) {
      const link = links.get(room.id)
      if (link) owners.set(link.areaId, roomLabel(room))
    }
    return { links, owners, areaNames: new Map(areas.map(area => [area.area_id, area.name])) }
  }, [rooms, levels, areas, live])

  // Leaving the floor stops the background work
  useEffect(() => () => running.current?.abort(), [])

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
  }, [rooms, wallMask, plan.image, plan.width, plan.aspect, plan.x, plan.z, plan.rotation, level?.id, aboveStreet, includeDoors, includeWindows, narrowOpenings, adaptiveDoorWidths, cleanGeometry, strictOpenings])

  useEffect(() => {
    if (!wallMask) return
    let cancelled = false
    void readOpeningMask(wallMask).then(
      mask => { if (!cancelled) setCandidates({ mask: wallMask, counts: countOpeningCandidates(mask) }) },
      () => { if (!cancelled) setCandidates(null) },
    )
    return () => { cancelled = true }
  }, [wallMask])

  // Asked again after every change, so closing one gap shows what is left. Once the area is a room, that is selected.
  const { excluded, activeOptions } = session
  const minRoomArea = (activeOptions ?? session.options).minRoomArea
  const detectedWidth = session.detectedScale?.width ?? plan.width
  useEffect(() => {
    if (!asked || asked.image !== plan.image || !rooms || !wallMask) return
    let cancelled = false
    void readOpeningMask(wallMask).then(mask => {
      if (cancelled) return
      const answer = explainArea(mask, detectedWidth, asked.point, rooms, excluded, minRoomArea)
      if (answer.kind === 'room') {
        setAsked(null)
        save({ selectedRoom: answer.room })
      } else setExplained({ asked, mask: wallMask, rooms, aspect: mask.width / mask.height, answer })
    }, () => { if (!cancelled) setAsked(null) })
    return () => { cancelled = true }
  }, [asked, plan.image, rooms, excluded, wallMask, detectedWidth, minRoomArea, save])
  const shownAnswer = asked?.image === plan.image && explained && !candidate && explained.asked === asked && explained.mask === wallMask && explained.rooms === rooms && explained.answer.kind !== 'room' ? { ...explained, answer: explained.answer } : null

  // ---- Detection

  /**
   * Runs detections in the background. Null when the result must not be used: it was cancelled, or the image or scale
   * changed meanwhile, so its rooms and sizes belong to something else.
   */
  async function run(settings: DetectionOptions[], edits: BoundaryEdit[], measure = false) {
    if (running.current) return null
    setPicking('off')
    const job = new AbortController()
    running.current = job
    setDetecting(true); setDetectError('')
    const { id, revision, width, aspect } = plan
    try {
      const jobs = await detectRooms(plan, settings, edits, job.signal, measure)
      const now = useReferencePlan.getState().plans[sessionKey]
      if (job.signal.aborted || now?.id !== id) return null
      if (now.revision !== revision || now.width !== width || now.aspect !== aspect) {
        setDetectError(t('The image or scale changed while rooms were being detected. Detect them again.'))
        return null
      }
      return jobs
    } catch (error) {
      if (!isAbort(error)) setDetectError(errorText(error, t('Room detection failed. Try again, or use another floor plan type.')))
      return null
    } finally {
      running.current = null
      setDetecting(false)
    }
  }

  /** Takes a result over as one undo step, with the room edits made until now; nothing was replaced before */
  function accept(result: DetectionResult, { edits, fresh, options, more = {} }: { edits: BoundaryEdit[]; fresh: boolean; options: DetectionOptions; more?: Partial<FloorPlanEditorSession> }) {
    const before = current()
    const used = { edits, options: { ...options }, scale: { width: plan.width, aspect: plan.aspect } }
    save({ ...(fresh ? { ...withDetection({ ...before, rooms: null, excluded: [] }, result, used), history: remembered(before), roomEdits: false } : withDetection(before, result, used)), ...more })
    setMerging(null)
    setChoices(null)
  }

  const nothingFound = () => setDetectError(current().rooms?.length
    ? t('No rooms were found with these settings, so your previous result was kept. Change the settings and try again.')
    : t('No enclosed rooms detected. Adjust detection settings and try again.'))

  /** Detects with one plan type. `fresh` starts over without the corrections. */
  async function detect({ edits, fresh = false, settings = current().options, keepIfEmpty = true }: { edits: BoundaryEdit[]; fresh?: boolean; settings?: DetectionOptions; keepIfEmpty?: boolean }) {
    const jobs = await run([settings], edits)
    if (!jobs) return
    const { result } = jobs[0]
    if (keepIfEmpty && !result.rooms.length && current().rooms?.length) nothingFound()
    else accept(finishDetection(result), { edits, fresh, options: settings })
  }

  /** Tries every plan type and lets the user choose between the results that differ */
  async function compareTypes({ edits, fresh }: { edits: BoundaryEdit[]; fresh: boolean }) {
    setChoices(null)
    const forImage = imageOptions(current().options)
    const presets = Object.keys(DETECTION_PRESETS) as DetectionPreset[]
    const settings = presets.map(preset => ({ ...DETECTION_PRESETS[preset], ...forImage }))
    const jobs = await run(settings, edits, true)
    if (!jobs) return
    const ranked = rankDetections(jobs.flatMap(({ result, measures }, index) => measures ? [{ preset: presets[index], result, measures }] : []))
    if (!ranked.length) return nothingFound()
    const results = ranked.map(({ preset, result }) => ({ preset, options: settings[presets.indexOf(preset)], result: finishDetection(result) }))
    setShownIndex(0)
    setChoices({ results, edits, fresh, plan })
  }

  function choose(index: number) {
    const chosen = shownChoices?.results[index]
    if (!shownChoices || !chosen) return
    accept(chosen.result, { ...shownChoices, options: chosen.options, more: { preset: chosen.preset, options: { ...chosen.options }, autoType: false } })
  }

  const cancel = () => running.current?.abort()

  function pickWall(point: Point2) {
    const wallHex = pickWallColor(plan.image, point)
    if (!wallHex) return
    // With the color of the background, everything would be a wall
    if (colorDistance(hexToRgb(wallHex), imageBackground(plan.image).color) < MIN_CONTRAST) return setPicking('background')
    setPicking('off')
    // Only changes the settings, like the other ones. Light or dark no longer matters: it would only say which to look for.
    const { wallColor: _previous, ...rest } = current().options
    save({ options: { ...rest, wallHex } })
  }

  function applyBoundary(edit: BoundaryEdit) {
    const { activeOptions, edits, options } = current()
    // A stroke is applied to the result on screen, with its own settings; an erased plan may well have no rooms
    void detect({ edits: [...edits, edit], settings: activeOptions ?? options, keepIfEmpty: false })
  }

  function ask(point: Point2) {
    setMerging(null)
    setFocus(null)
    setAsked({ point, image: plan.image })
    save({ selectedRoom: null })
  }

  function closeGap(gap: PlanGap, tool: BoundaryEdit['tool']) {
    if (!shownAnswer || running.current) return
    save({ showWalls: true })
    applyBoundary(closingEdit(gap, tool, Math.max(MIN_CLOSING, current().thicknessM), plan.width, shownAnswer.aspect))
  }

  function showGap(gap: PlanGap) {
    const x = (gap.from.x + gap.to.x) / 2, y = (gap.from.y + gap.to.y) / 2
    const size = Math.max(0.12, Math.abs(gap.to.x - gap.from.x) * 2, Math.abs(gap.to.y - gap.from.y) * 2)
    setFocus({ area: { x: x - size / 2, y: y - size / 2, width: size, height: size }, plain: true })
  }

  function step(to: typeof undone) {
    const patch = to(current())
    if (!patch || running.current) return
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
    // Type and area follow the name until the user chooses them
    rename: (id, name) => changeRoom(id, room => ({ ...room, name: name || undefined })),
    setType: (id, spaceType) => changeRoom(id, room => ({ ...room, spaceType, typeSet: true })),
    setArea: (id, areaId) => changeRoom(id, room => ({ ...room, areaId })),
    confirm: id => changeRoom(id, room => room),
    exclude: id => {
      const room = current().rooms?.find(entry => entry.id === id)
      if (room) changeRooms(all => all.filter(entry => entry.id !== id), { excluded: [...current().excluded, room], selectedRoom: null })
      setMerging(null)
    },
    setMerging,
  }

  /** Brings all excluded regions back, or only one */
  function restoreExcluded(only?: number) {
    const left = current().excluded
    const back = left.filter((_, index) => only === undefined || index === only)
    changeRooms(all => {
      let id = Math.max(0, ...all.map(room => room.id))
      return [...all, ...back.map(room => ({ ...room, id: ++id }))].sort((a, b) => b.area - a.area)
    }, { excluded: left.filter(room => !back.includes(room)) })
  }

  function selectRoom(id: number) {
    setAsked(null)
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
    setAsked(null)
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
      const input = readDetectionInput(plan)
      const { wallColor } = current().activeOptions ?? current().options
      const symbols = input && includeDoors ? doorSymbolReader(input, wallColor) : undefined
      const made = buildFloorPlanImport(plan, rooms, mask, { doors: includeDoors, windows: includeWindows, narrowOpenings, adaptiveDoorWidths, cleanGeometry, strictOpenings, aboveStreet, symbols })
      setPreview({ ...made, suggestions: input ? suggestItems(plan, input, wallColor, made) : [] })
      setSelectedItemId(null)
      setPreviewOpen(true)
      openStep(sessionKey, 'review')
    } catch (error) {
      if (revision === importRevision.current) setImportError(errorText(error, t('The 3D preview could not be made. Detect rooms again and try once more.')))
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
    // Generated rooms are in the order of the detected ones
    const generated = preview.rooms.map((room, index) => {
      const link = rooms?.[index] && links.get(rooms[index].id)
      return link ? { ...room, areaId: link.areaId } : room
    })
    state.setLayout({ ...state.layout, levels: state.layout.levels.map(l => l.id === target.id ? { ...l, rooms: generated, items: preview.items } : l) }, state.unplaced)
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

  const toggleSuggested = (id: string) => {
    const next = preview && toggleSuggestion(preview, id)
    setImportError(next ? '' : t('There is not enough room for the stairs here.'))
    if (next) setPreview(next)
  }

  const answerCard = (place: 'plan' | 'panel') => shownAnswer && <FloorPlanAreaAnswer place={place} answer={shownAnswer.answer} busy={detecting} minRoomArea={minRoomArea}
    onShowGap={showGap} onCloseGap={closeGap} onRestore={restoreExcluded} onClose={() => setAsked(null)} />
  const answer = shownAnswer?.answer

  const actions = chosen && <RoomActions room={chosen} aboveStreet={aboveStreet} areas={{ areas, link: links.get(chosen.id), owners }} canMerge={(rooms?.length ?? 0) > 1} merging={merging === chosen.id} changes={changes} />

  return (
    <>
      {surface && !(previewOpen && preview) && createPortal(<FloorPlanWorkspace
        plan={plan}
        image={image}
        wallMask={candidate?.wallMask ?? wallMask}
        rooms={candidate?.rooms ?? rooms}
        readOnly={Boolean(candidate)}
        selectedRoom={candidate ? null : selectedRoom}
        tool={session.tool}
        thicknessM={session.thicknessM}
        snap={session.snap}
        showWalls={session.showWalls || Boolean(candidate)}
        canUndo={session.history.length > 0}
        canRedo={session.future.length > 0}
        busy={detecting}
        focus={focus}
        picking={plan.step === 'detect' ? picking : 'off'}
        onPick={pickWall}
        onPickCancel={() => setPicking('off')}
        asked={shownAnswer && answer ? { point: shownAnswer.asked.point, path: 'path' in answer ? answer.path : '', gaps: answer.kind === 'open' ? answer.gaps : [], card: answerCard('plan') } : null}
        actions={candidate ? null : actions}
        onTool={tool => save({ tool, ...(tool === 'select' ? {} : { showWalls: true }) })}
        onThicknessM={thicknessM => save({ thicknessM })}
        onSnap={snap => save({ snap })}
        onShowWalls={showWalls => save({ showWalls })}
        onSelectRoom={selectRoom}
        onAsk={ask}
        onAskClose={() => setAsked(null)}
        onBoundary={applyBoundary}
        onUndo={() => step(undone)}
        onRedo={() => step(redone)}
        onCancel={cancel}
        onReturn={() => useReferencePlan.getState().update(sessionKey, { open: false })}
      />, document.body)}
      {surface && previewOpen && preview && createPortal(
        <GeneratedFloorPlanPreview plan={plan} image={image} wallMask={wallMask} preview={preview} selectedItemId={selectedItemId} onSelectItem={setSelectedItemId} onClose={() => setPreviewOpen(false)} />,
        document.body,
      )}
      {surface && shownAnswer && <div className="mb-3 rounded-xl border border-warn/60 p-3 lg:hidden">{answerCard('panel')}</div>}
      {plan.step === 'detect' && <FloorPlanDetectStep
        plan={plan}
        session={session}
        counts={counts}
        busy={detecting}
        error={detectError}
        choices={shownChoices && <PlanTypeChoices
          choices={shownChoices.results.map(({ preset, result }) => ({ preset, rooms: result.rooms, wallMask: result.wallMask }))}
          image={image}
          aspect={plan.aspect}
          shown={shownIndex}
          onShow={setShownIndex}
          onChoose={choose}
          onClose={() => { setChoices(null); save({ autoType: false }) }}
        />}
        picking={picking !== 'off'}
        onPicking={start => {
          setPicking(start ? 'on' : 'off')
          if (start) openStep(sessionKey, 'detect')
        }}
        onChange={save}
        onDetect={fresh => {
          openStep(sessionKey, 'detect')
          const edits = fresh ? [] : current().edits
          void (current().autoType ? compareTypes({ edits, fresh }) : detect({ edits, fresh }))
        }}
        onCancel={cancel}
        onReview={() => openStep(sessionKey, 'review')}
      />}
      {plan.step === 'review' && <FloorPlanReviewStep
        planKey={sessionKey}
        plan={plan}
        session={session}
        tasks={reviewTasks(session, preview)}
        links={links}
        areaNames={areaNames}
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
        onRestoreExcluded={() => restoreExcluded()}
        onPreview={() => void makePreview()}
        onExpandPreview={() => { openStep(sessionKey, 'review'); setPreviewOpen(true) }}
        onCancelPreview={() => setPreview(null)}
        onSelectItem={setSelectedItemId}
        onEditDoor={editDoor}
        onToggleSuggestion={toggleSuggested}
        onTurnSuggestion={id => { if (preview) setPreview(turnSuggestion(preview, id)) }}
        onGenerate={generate}
      />}
    </>
  )
}
