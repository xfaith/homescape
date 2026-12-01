import { DETECTION_PRESETS, type DetectionOptions, type DetectionPreset, type DetectionResult, type BoundaryEdit } from './floorPlanDetection'
import type { CorrectionSnapshot, FloorPlanEditorSession, ReferenceScale } from './floorPlanEditor'
import type { FloorPlanImport, OpeningDiagnostic } from './floorPlanImport'
import { carryRoomEdits } from './floorPlanRegions'
import type { GuideStep, ReferencePlan } from './referencePlan'

/* Steps of the floor plan guide and the changes they make to a correction session. Pure: the UI saves the results. */

export const GUIDE_STEPS: readonly GuideStep[] = ['image', 'scale', 'detect', 'review']
const HISTORY = 12

/** Same settings; a missing switch counts as off */
export const sameOptions = (a: DetectionOptions, b: DetectionOptions) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].every(key => (a[key as keyof DetectionOptions] ?? false) === (b[key as keyof DetectionOptions] ?? false))

/** The settings that describe the image, not the plan type: they stay when the type changes */
export const imageOptions = ({ wallColor, wallHex }: DetectionOptions): Pick<DetectionOptions, 'wallColor' | 'wallHex'> => ({ ...(wallColor && { wallColor }), ...(wallHex && { wallHex }) })

export type OutdatedReason = 'image' | 'scale' | 'settings'

/** Why the detected rooms no longer match the image, the scale or the settings; empty when they do */
export function outdatedReasons(plan: Pick<ReferencePlan, 'width' | 'aspect'>, session: FloorPlanEditorSession | undefined): OutdatedReason[] {
  if (!session || session.rooms === null) return []
  if (!session.wallMask) return ['image']
  const reasons: OutdatedReason[] = []
  const { detectedScale: at, activeOptions } = session
  if (at && (at.width !== plan.width || at.aspect !== plan.aspect)) reasons.push('scale')
  if (activeOptions && !sameOptions(activeOptions, session.options)) reasons.push('settings')
  return reasons
}

export type StepState = 'todo' | 'done' | 'attention' | 'blocked'

export function stepStates(plan: ReferencePlan, session: FloorPlanEditorSession | undefined, floorEmpty: boolean): Record<GuideStep, StepState> {
  const scaled = plan.scaleSource !== 'none'
  const detected = Boolean(session?.rooms?.length)
  return {
    image: floorEmpty ? 'done' : 'attention',
    scale: !scaled ? 'todo' : plan.scaleSource === 'estimated' ? 'attention' : 'done',
    detect: !scaled ? 'blocked' : outdatedReasons(plan, session).length ? 'attention' : detected ? 'done' : 'todo',
    // Without a mask there is nothing to build from; other outdated results can still be reviewed
    review: scaled && detected && session?.wallMask ? 'todo' : 'blocked',
  }
}

export const snapshotOf = (s: FloorPlanEditorSession): CorrectionSnapshot | null => s.rooms === null ? null : {
  rooms: s.rooms, excluded: s.excluded, wallMask: s.wallMask, edits: s.edits, roomEdits: s.roomEdits,
  detectedScale: s.detectedScale, activeOptions: s.activeOptions, skipped: s.skipped, lost: s.lost,
}

/** The current state as an undo step; a result without a mask belongs to another image and cannot come back */
export function remembered(s: FloorPlanEditorSession): CorrectionSnapshot[] {
  const step = s.wallMask ? snapshotOf(s) : null
  return step ? [...s.history.slice(1 - HISTORY), step] : s.history
}

export function undone(s: FloorPlanEditorSession): Partial<FloorPlanEditorSession> | null {
  const step = s.history.at(-1), now = snapshotOf(s)
  return step ? { ...step, history: s.history.slice(0, -1), future: now ? [...s.future, now] : [], selectedRoom: null } : null
}

export function redone(s: FloorPlanEditorSession): Partial<FloorPlanEditorSession> | null {
  const step = s.future.at(-1)
  return step ? { ...step, history: remembered(s), future: s.future.slice(0, -1), selectedRoom: null } : null
}

/** A new detection result with the user's room edits carried over, as one undo step */
export function withDetection(s: FloorPlanEditorSession, result: DetectionResult, used: { edits: BoundaryEdit[]; options: DetectionOptions; scale: ReferenceScale }): Partial<FloorPlanEditorSession> {
  const carried = s.rooms ? carryRoomEdits(s.rooms, s.excluded, result.rooms) : { rooms: result.rooms, excluded: [], lost: [] }
  return {
    ...carried,
    history: remembered(s),
    wallMask: result.wallMask,
    edits: used.edits,
    activeOptions: used.options,
    detectedScale: used.scale,
    skipped: result.skippedAt ?? [],
    selectedRoom: carried.rooms.some(room => room.id === s.selectedRoom) ? s.selectedRoom : null,
  }
}

// ---- Simple adjustments: a few steps around the chosen plan type; the single settings stay available under Advanced

/** Steps to each side of the plan type's own values */
export const TUNING_STEPS = 3
const WALL_STEP = 15
const GAP_STEP = 0.2
const REPAIR_STEP = 0.03
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))
const round = (n: number) => Math.round(n * 100) / 100
const toStep = (n: number) => clamp(Math.round(n), -TUNING_STEPS, TUNING_STEPS)

export const tuningOf = (preset: DetectionPreset, options: DetectionOptions) => ({
  walls: toStep((options.threshold - DETECTION_PRESETS[preset].threshold) / WALL_STEP),
  gaps: toStep((options.maxDoorGap - DETECTION_PRESETS[preset].maxDoorGap) / GAP_STEP),
  furniture: Boolean(options.neutralWallFilter && options.suppressDetachedObjects),
})

/** More walls: lighter lines count as walls too */
export const tuneWalls = (preset: DetectionPreset, options: DetectionOptions, step: number): DetectionOptions =>
  ({ ...options, threshold: clamp(DETECTION_PRESETS[preset].threshold + toStep(step) * WALL_STEP, 40, 200) })

/** Wider gaps between walls are closed (a doorway, or a wall drawn with breaks) */
export const tuneGaps = (preset: DetectionPreset, options: DetectionOptions, step: number): DetectionOptions => ({
  ...options,
  maxDoorGap: round(clamp(DETECTION_PRESETS[preset].maxDoorGap + toStep(step) * GAP_STEP, 0, 2.5)),
  maxRepairGap: round(clamp(DETECTION_PRESETS[preset].maxRepairGap + toStep(step) * REPAIR_STEP, 0, 0.3)),
})

export const tuneFurniture = (options: DetectionOptions, ignore: boolean): DetectionOptions => ({ ...options, neutralWallFilter: ignore, suppressDetachedObjects: ignore })

// ---- What is left to look at before generating

/** Part of the image to show, in normalized coordinates */
export interface PlanArea { x: number; y: number; width: number; height: number }

export type ReviewTask = { id: string; area: PlanArea } & (
  | { code: 'unclear' | 'unnamed'; room: number }
  | { code: 'skipped' }
  | { code: 'opening'; entry: OpeningDiagnostic }
)

const around = (x: number, y: number): PlanArea => ({ x: x - 0.06, y: y - 0.06, width: 0.12, height: 0.12 })

export function reviewTasks(session: FloorPlanEditorSession, preview: FloorPlanImport | null): ReviewTask[] {
  const rooms = session.rooms ?? []
  const roomTask = (code: 'unclear' | 'unnamed') => (room: (typeof rooms)[number]): ReviewTask =>
    ({ id: `${code}:${room.id}`, code, room: room.id, area: { x: room.x, y: room.y, width: room.width, height: room.height } })
  return [
    ...rooms.filter(room => room.unclear).map(roomTask('unclear')),
    ...(preview?.openingDiagnostics ?? []).flatMap((entry, i): ReviewTask[] => entry.reason === 'accepted' ? [] : [{ id: `opening:${i}`, code: 'opening', entry, area: around(entry.imageX, entry.imageY) }]),
    ...session.skipped.map((point, i): ReviewTask => ({ id: `skipped:${i}`, code: 'skipped', area: around(point.x, point.y) })),
    ...rooms.filter(room => !room.name && !room.unclear).map(roomTask('unnamed')),
  ]
}
