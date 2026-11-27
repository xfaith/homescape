import { create } from 'zustand'
import { DETECTION_PRESETS, type BoundaryEdit, type BoundaryTool, type DetectionOptions, type DetectionPreset, type DetectedRoom } from './floorPlanDetection'

export interface CorrectionSnapshot {
  rooms: DetectedRoom[]
  wallMask: string
  edits: BoundaryEdit[]
  roomEdits: boolean
}

export interface FloorPlanEditorSession {
  preset: DetectionPreset
  options: DetectionOptions
  rooms: DetectedRoom[] | null
  wallMask: string
  showWalls: boolean
  selectedRoom: number | null
  tool: BoundaryTool | 'select'
  thicknessM: number
  snap: boolean
  edits: BoundaryEdit[]
  roomEdits: boolean
  history: CorrectionSnapshot[]
  activeOptions: DetectionOptions | null
  mergeTarget: number | null
  includeDoors: boolean
  includeWindows: boolean
  narrowOpenings: boolean
  adaptiveDoorWidths: boolean
  cleanGeometry: boolean
  strictOpenings: boolean
  workspaceOpen: boolean
  /** Reference width (m) the rooms were detected at; their metric sizes are rescaled when it changes. */
  referenceWidth: number | null
}

interface FloorPlanEditorState {
  sessions: Record<string, FloorPlanEditorSession>
  /**
   * The session whose 2D workspace is on screen right now. A session's own workspaceOpen flag survives switching
   * floors and homes; this one is cleared when its panel unmounts, so the 3D editor never stays hidden behind nothing.
   */
  activeWorkspace: string | null
  save: (key: string, session: Partial<FloorPlanEditorSession>) => void
  remove: (key: string) => void
  setActiveWorkspace: (key: string | null) => void
}

export const createFloorPlanEditorSession = (): FloorPlanEditorSession => ({
  preset: 'detailed',
  options: { ...DETECTION_PRESETS.detailed },
  rooms: null,
  wallMask: '',
  showWalls: true,
  selectedRoom: null,
  tool: 'select',
  thicknessM: 0.2,
  snap: true,
  edits: [],
  roomEdits: false,
  history: [],
  activeOptions: null,
  mergeTarget: null,
  includeDoors: false,
  includeWindows: false,
  narrowOpenings: false,
  adaptiveDoorWidths: false,
  cleanGeometry: false,
  strictOpenings: false,
  workspaceOpen: true,
  referenceWidth: null,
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
      [key]: { ...(state.sessions[key] ?? createFloorPlanEditorSession()), ...session },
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
 * Rescales the metric fields of detected rooms after the reference width changed. Their regions are stored in
 * normalized image coordinates, so only metres change: lengths by the width ratio, areas by its square.
 */
export function rescaleDetectedRooms(rooms: DetectedRoom[], fromWidth: number, toWidth: number): DetectedRoom[] {
  if (!(fromWidth > 0 && toWidth > 0) || fromWidth === toWidth) return rooms
  const k = toWidth / fromWidth
  return rooms.map(room => ({ ...room, widthM: room.widthM * k, depthM: room.depthM * k, area: room.area * k * k }))
}
