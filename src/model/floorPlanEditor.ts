import { create } from 'zustand'
import type { Point2 } from './floorPlanCoordinates'
import { DETECTION_PRESETS, type BoundaryEdit, type BoundaryTool, type DetectionOptions, type DetectionPreset, type DetectedRoom } from './floorPlanDetection'

/** Scale of a reference image: its width in metres and its width to height ratio */
export interface ReferenceScale {
  width: number
  aspect: number
}

export interface CorrectionSnapshot {
  rooms: DetectedRoom[]
  /** Regions the user left out; a new detection leaves them out again */
  excluded: DetectedRoom[]
  wallMask: string
  edits: BoundaryEdit[]
  roomEdits: boolean
  /** Scale the rooms were detected at. Detection thresholds are in metres, so at another scale the result is out of date. */
  detectedScale: ReferenceScale | null
  /** Settings this result was detected with */
  activeOptions: DetectionOptions | null
  /** Centers of enclosed regions that were left out as too small or irregular */
  skipped: Point2[]
  /** Room names the last detection could not place */
  lost: string[]
}

/** Corrections of one reference image: the current result (as in an undo step), the tools and the import settings */
export interface FloorPlanEditorSession extends Omit<CorrectionSnapshot, 'rooms'> {
  preset: DetectionPreset
  /** Compare all plan types at the next detection and let the user choose between the results */
  autoType: boolean
  options: DetectionOptions
  rooms: DetectedRoom[] | null
  showWalls: boolean
  selectedRoom: number | null
  tool: BoundaryTool | 'select'
  thicknessM: number
  snap: boolean
  history: CorrectionSnapshot[]
  /** Undone steps that can be redone, the next one last. Cleared by every new step (see save). */
  future: CorrectionSnapshot[]
  includeDoors: boolean
  includeWindows: boolean
  narrowOpenings: boolean
  adaptiveDoorWidths: boolean
  cleanGeometry: boolean
  strictOpenings: boolean
}

interface FloorPlanEditorState {
  sessions: Record<string, FloorPlanEditorSession>
  /**
   * The session whose large 2D surface is on screen right now. The plan's own `open` flag survives switching floors and
   * homes; this one is cleared when its panel unmounts, so the 3D editor never stays hidden behind nothing.
   */
  activeWorkspace: string | null
  /** A new undo step (`history` without `future`) ends what could be redone, so no change has to think of it */
  save: (key: string, session: Partial<FloorPlanEditorSession>) => void
  remove: (key: string) => void
  setActiveWorkspace: (key: string | null) => void
}

export const createFloorPlanEditorSession = (): FloorPlanEditorSession => ({
  preset: 'detailed',
  autoType: true,
  options: { ...DETECTION_PRESETS.detailed },
  rooms: null,
  excluded: [],
  skipped: [],
  lost: [],
  wallMask: '',
  showWalls: true,
  selectedRoom: null,
  tool: 'select',
  thicknessM: 0.2,
  snap: true,
  edits: [],
  roomEdits: false,
  history: [],
  future: [],
  activeOptions: null,
  includeDoors: false,
  includeWindows: false,
  narrowOpenings: false,
  adaptiveDoorWidths: false,
  cleanGeometry: false,
  strictOpenings: false,
  detectedScale: null,
})

/**
 * Editing sessions are intentionally memory-only, like reference images. They
 * survive switching panels and 2D/3D modes, but disappear on a page reload.
 */
export const useFloorPlanEditor = create<FloorPlanEditorState>((set) => ({
  sessions: {},
  activeWorkspace: null,
  save: (key, session) => set(state => ({
    sessions: {
      ...state.sessions,
      [key]: { ...(state.sessions[key] ?? createFloorPlanEditorSession()), ...(session.history && { future: [] }), ...session },
    },
  })),
  remove: key => set(state => {
    const sessions = { ...state.sessions }
    delete sessions[key]
    return { sessions, activeWorkspace: state.activeWorkspace === key ? null : state.activeWorkspace }
  }),
  setActiveWorkspace: key => set({ activeWorkspace: key }),
}))

/** True while a 2D floor plan workspace covers the scene: global 3D shortcuts must stay off. */
export const floorPlanWorkspaceActive = () => useFloorPlanEditor.getState().activeWorkspace !== null

/**
 * Rescales the metric fields of detected rooms after the reference scale changed. Their regions are stored in normalized
 * image coordinates, so only metres change.
 */
export function rescaleDetectedRooms(rooms: DetectedRoom[], from: ReferenceScale, to: ReferenceScale): DetectedRoom[] {
  const kx = to.width / from.width
  const kz = (to.width / to.aspect) / (from.width / from.aspect)
  if (!(kx > 0 && kz > 0 && Number.isFinite(kx * kz)) || (kx === 1 && kz === 1)) return rooms
  return rooms.map(room => ({ ...room, widthM: room.widthM * kx, depthM: room.depthM * kz, area: room.area * kx * kz }))
}

/**
 * Everything in a session measured in metres, at a new reference scale, undo steps included. Painted strokes keep their
 * thickness on the image, otherwise the next detection would draw them thicker or thinner than the user did.
 */
export function rescaleSession(session: FloorPlanEditorSession, from: ReferenceScale, to: ReferenceScale): Partial<FloorPlanEditorSession> {
  const k = to.width / from.width
  const rescaleEdits = (edits: BoundaryEdit[]) => edits.map(edit => ({ ...edit, thicknessM: edit.thicknessM * k }))
  const rescaleStep = (step: CorrectionSnapshot) => ({ ...step, rooms: rescaleDetectedRooms(step.rooms, from, to), excluded: rescaleDetectedRooms(step.excluded, from, to), edits: rescaleEdits(step.edits) })
  return {
    rooms: session.rooms && rescaleDetectedRooms(session.rooms, from, to),
    excluded: rescaleDetectedRooms(session.excluded, from, to),
    edits: rescaleEdits(session.edits),
    history: session.history.map(rescaleStep),
    future: session.future.map(rescaleStep),
  }
}
