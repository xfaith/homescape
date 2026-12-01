import { t } from '@/i18n'
import type { Point2 } from './floorPlanCoordinates'
import { DETECTION_PRESETS, SPACE_TYPES, type BoundaryEdit, type BoundaryTool, type DetectedRoom, type DetectionOptions, type DetectionPreset } from './floorPlanDetection'
import { createFloorPlanEditorSession, type FloorPlanEditorSession, type ReferenceScale } from './floorPlanEditor'
import { GUIDE_STEPS } from './floorPlanGuide'
import { MIN_CROP, renderImage } from './floorPlanImage'
import { affine, depthAt, IDENTITY, invert, isIdentity, UNIT_CORNERS, type Corners, type Projection } from './floorPlanProjection'
import { regionRuns } from './floorPlanRegions'
import { isHexColor } from './floorPlanWallColor'
import { uid } from './ids'
import { UserError } from './userError'
import { decodeReference, imageHeaderSize, MAX_REFERENCE_WIDTH, MAX_TEXTURE_SIZE, MIN_REFERENCE_WIDTH, workingImage, type ImageAdjustment, type ReferencePlan, type ScaleMeasurement, type ScaleSource } from './referencePlan'

/*
 * A floor plan project: the uploaded image, its scale and crop, and the corrections, as plain data. Browser drafts
 * (floorPlanDrafts.ts) and project files share this format. Everything read back is checked field by field: a file can come
 * from anyone, and a draft can be from another version. Undo steps are not part of it.
 */

/**
 * 1: `toSource` as six affine numbers. 2: as a projection (photos taken at an angle), corners, wall color, automatic type.
 * 3: garages and balconies, Home Assistant areas. */
export const PROJECT_VERSION = 3
const APP = 'homescape-floor-plan'
const MAX_FILE = 80 * 1024 * 1024
const MAX_SOURCE = 40 * 1024 * 1024
const MAX_MASK = 12 * 1024 * 1024
/** Detection works on at most this many pixels per side */
const MAX_MASK_SIDE = 1024
const MAX_ROOMS = 20_000
const MAX_EDITS = 5000
const MAX_PATH = 20_000_000
/**
 * Rooms never overlap, so together they cover the image (1000 x 1000) at most once. Three times leaves room for rounding;
 * more only makes every later step slow, such as a crop.
 */
const MAX_TOTAL_AREA = 3_000_000
/** Points may lie outside a cropped image, but not arbitrarily far */
const FAR = 1000
/** Image proportions: the header check allows sides of 1 to 16384 pixels */
const MAX_ASPECT = 20_000
const PNG_PREFIX = 'data:image/png;base64,'

export type PlanData = Pick<ReferencePlan, 'name' | 'aspect' | 'width' | 'scaleSource' | 'measurements' | 'step' | 'scaleDraft' | 'imageDraft' | 'cornerDraft' | 'x' | 'z' | 'rotation' | 'opacity' | 'toSource'> & { imageWidth: number; imageHeight: number }
export type SessionData = Omit<FloorPlanEditorSession, 'history' | 'future' | 'selectedRoom' | 'tool'>

export interface ProjectData {
  app: typeof APP
  v: number
  plan: PlanData
  session: SessionData | null
}

/** 'newer' data comes from a later version of Homescape and must never be overwritten by this one */
export class ProjectError extends UserError {
  code: 'unreadable' | 'newer'
  constructor(code: 'unreadable' | 'newer') {
    super(code === 'newer' ? t('This floor plan was saved by a newer version of Homescape. Update Homescape to open it.') : t('This floor plan file cannot be read.'))
    this.code = code
  }
}

/** Plain data to store, already checked: nothing is ever saved that could not be opened again */
export function projectData(plan: ReferencePlan, session: FloorPlanEditorSession | undefined): ProjectData {
  const { name, aspect, width, scaleSource, measurements, step, scaleDraft, imageDraft, cornerDraft, x, z, rotation, opacity, toSource } = plan
  let saved: SessionData | null = null
  if (session) {
    const { history: _history, future: _future, selectedRoom: _selected, tool: _tool, ...rest } = session
    saved = rest
  }
  return readProject({
    app: APP,
    v: PROJECT_VERSION,
    plan: { name: name.slice(0, 300), aspect, width, scaleSource, measurements, step, scaleDraft, imageDraft, cornerDraft, x, z, rotation, opacity, toSource, imageWidth: plan.image.width, imageHeight: plan.image.height },
    session: saved,
  })
}

// ---- Reading

type Raw = Record<string, unknown>
const fail = (): never => { throw new ProjectError('unreadable') }
const object = (value: unknown): Raw => (value && typeof value === 'object' && !Array.isArray(value) ? value as Raw : fail())
const number = (value: unknown, min: number, max: number): number => (typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : fail())
const text = (value: unknown, max: number): string => (typeof value === 'string' && value.length <= max ? value : fail())
const flag = (value: unknown): boolean => (typeof value === 'boolean' ? value : fail())
const list = <T>(value: unknown, max: number, read: (entry: unknown) => T): T[] => (Array.isArray(value) && value.length <= max ? value.map(read) : fail())
const oneOf = <T extends string>(value: unknown, options: readonly T[]): T => (options.includes(value as T) ? value as T : fail())
const optional = <T>(value: unknown, read: (entry: unknown) => T): T | null => (value === null || value === undefined ? null : read(value))

const SCALE_SOURCES: readonly ScaleSource[] = ['none', 'estimated', 'typed', 'measured']
const TOOLS: readonly BoundaryTool[] = ['wall', 'outdoor', 'door', 'opening', 'window', 'erase', 'virtual']
const PRESETS = Object.keys(DETECTION_PRESETS) as DetectionPreset[]
const OPTION_RANGES = {
  threshold: [0, 255], windowThreshold: [0, 255], minWallLength: [0.05, 5], minWallThickness: [0.01, 1], maxDoorGap: [0, 5],
  maxWindowGap: [0, 10], minRoomArea: [0.1, 50], maxRepairGap: [0, 1], hatchRadius: [0, 6],
} as const
const OPTION_FLAGS = ['outlinedOpenings', 'neutralWallFilter', 'exteriorWindowsOnly', 'suppressDetachedObjects', 'hatchNoiseFilter', 'outlinedWalls'] as const

const readPoint = (value: unknown): Point2 => {
  const raw = object(value)
  return { x: number(raw.x, -FAR, FAR), y: number(raw.y, -FAR, FAR) }
}

const readLine = (value: unknown): ScaleMeasurement => {
  const raw = object(value)
  return { id: text(raw.id, 80), a: readPoint(raw.a), b: readPoint(raw.b), distance: optional(raw.distance, entry => number(entry, 0, Number.MAX_VALUE)) }
}

const readAdjustment = (value: unknown): ImageAdjustment => {
  const raw = object(value), crop = object(raw.crop)
  const x = number(crop.x, 0, 1), y = number(crop.y, 0, 1)
  return {
    turns: Math.round(number(raw.turns, 0, 3)),
    angle: number(raw.angle, -45, 45),
    mirror: raw.mirror === undefined ? false : flag(raw.mirror),
    crop: { x, y, w: number(crop.w, MIN_CROP / 2, 1.0001 - x), h: number(crop.h, MIN_CROP / 2, 1.0001 - y) },
  }
}

function readOptions(value: unknown): DetectionOptions {
  const raw = object(value)
  const options = {} as DetectionOptions
  for (const [key, [min, max]] of Object.entries(OPTION_RANGES)) options[key as keyof typeof OPTION_RANGES] = number(raw[key], min, max)
  for (const key of OPTION_FLAGS) if (raw[key] !== undefined) options[key] = flag(raw[key])
  if (raw.wallColor !== undefined) options.wallColor = oneOf(raw.wallColor, ['dark', 'light'] as const)
  if (raw.wallHex !== undefined) options.wallHex = isHexColor(text(raw.wallHex, 7)) ? raw.wallHex as string : fail()
  return options
}

/** A region path made only of the rectangles the detector writes, with a bounded total area */
function readPath(value: unknown): string {
  const path = text(value, MAX_PATH)
  const number1 = String.raw`\d+(?:\.\d+)?(?:e-?\d+)?`
  if (path.replace(new RegExp(`M${number1} ${number1}h${number1}v${number1}h-${number1}Z ?`, 'g'), '')) return fail()
  const runs = regionRuns(path)
  let area = 0
  for (const [x, y, w, h] of runs) {
    if (!(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 1001 && y + h <= 1001)) return fail()
    area += w * h
  }
  return runs.length && area <= 1_500_000 ? path : fail()
}

function readRoom(value: unknown): DetectedRoom {
  const raw = object(value)
  const regionPath = readPath(raw.regionPath)
  const name = optional(raw.name, entry => text(entry, 200))
  const spaceType = optional(raw.spaceType, entry => oneOf(entry, SPACE_TYPES))
  const pieceRuns = optional(raw.pieceRuns, entry => list(entry, 10_000, count => Math.round(number(count, 1, 1_000_000))))
  return {
    id: Math.round(number(raw.id, 0, 1_000_000)),
    x: number(raw.x, 0, 1), y: number(raw.y, 0, 1), width: number(raw.width, 1e-6, 1.001), height: number(raw.height, 1e-6, 1.001),
    widthM: number(raw.widthM, 0, 1e9), depthM: number(raw.depthM, 0, 1e9), area: number(raw.area, 0, 1e15), confidence: number(raw.confidence, 0, 1e6),
    labelX: number(raw.labelX, 0, 1), labelY: number(raw.labelY, 0, 1),
    regionPath,
    ...(name !== null && { name }),
    ...(spaceType !== null && { spaceType }),
    ...(pieceRuns !== null && { pieceRuns }),
    // Null means the user wants no area, so it is kept
    ...(raw.areaId !== undefined && { areaId: optional(raw.areaId, entry => text(entry, 200)) }),
    ...(raw.typeSet === true && { typeSet: true }),
    ...(raw.unclear === true && { unclear: true }),
  }
}

const readEdit = (value: unknown): BoundaryEdit => {
  const raw = object(value)
  return { tool: oneOf(raw.tool, TOOLS), from: readPoint(raw.from), to: readPoint(raw.to), thicknessM: number(raw.thicknessM, 1e-9, 1e6) }
}

const readScale = (value: unknown): ReferenceScale => {
  const raw = object(value)
  return { width: number(raw.width, MIN_REFERENCE_WIDTH, MAX_REFERENCE_WIDTH), aspect: number(raw.aspect, 1 / MAX_ASPECT, MAX_ASPECT) }
}

/** The mask is used as an image address, so only an embedded PNG of a size the detector can make is accepted */
function readMask(value: unknown): string {
  const mask = text(value, MAX_MASK)
  if (!mask) return ''
  if (!mask.startsWith(PNG_PREFIX)) return fail()
  const size = imageHeaderSize(fromBase64(mask.slice(PNG_PREFIX.length, PNG_PREFIX.length + 64)))
  return size && size.width > 0 && size.height > 0 && size.width <= MAX_MASK_SIDE && size.height <= MAX_MASK_SIDE ? mask : fail()
}

function readSession(value: unknown): SessionData {
  const raw = object(value)
  const rooms = optional(raw.rooms, entry => list(entry, MAX_ROOMS, readRoom))
  if (rooms && new Set(rooms.map(room => room.id)).size !== rooms.length) return fail()
  const excluded = list(raw.excluded, MAX_ROOMS, readRoom)
  let covered = 0
  for (const room of [...(rooms ?? []), ...excluded]) for (const [, , w, h] of regionRuns(room.regionPath)) covered += w * h
  if (covered > MAX_TOTAL_AREA) return fail()
  return {
    preset: oneOf(raw.preset, PRESETS),
    // Version 1 always had a type chosen by the user
    autoType: raw.autoType === undefined ? false : flag(raw.autoType),
    options: readOptions(raw.options),
    activeOptions: optional(raw.activeOptions, readOptions),
    rooms,
    excluded,
    wallMask: rooms ? readMask(raw.wallMask) : '',
    edits: list(raw.edits, MAX_EDITS, readEdit),
    roomEdits: flag(raw.roomEdits),
    detectedScale: optional(raw.detectedScale, readScale),
    skipped: list(raw.skipped, 100_000, readPoint),
    lost: list(raw.lost, MAX_ROOMS, entry => text(entry, 200)),
    showWalls: flag(raw.showWalls),
    thicknessM: number(raw.thicknessM, 0.01, 2),
    snap: flag(raw.snap),
    includeDoors: flag(raw.includeDoors),
    includeWindows: flag(raw.includeWindows),
    narrowOpenings: flag(raw.narrowOpenings),
    adaptiveDoorWidths: flag(raw.adaptiveDoorWidths),
    cleanGeometry: flag(raw.cleanGeometry),
    strictOpenings: flag(raw.strictOpenings),
  }
}

const readCorners = (value: unknown): Corners => {
  const corners = list(value, 4, readPoint)
  return corners.length === 4 ? corners as Corners : fail()
}

/** Six numbers in version 1 (in the order of canvas transforms), nine since version 2. The whole view must be in front of the horizon. */
function readView(value: unknown, version: number): Projection {
  const numbers = list(value, 9, entry => number(entry, -FAR, FAR))
  if (numbers.length !== (version === 1 ? 6 : 9)) return fail()
  const view = version === 1 ? affine(...numbers as [number, number, number, number, number, number]) : numbers as Projection
  return invert(view) && UNIT_CORNERS.every(corner => depthAt(view, corner) > 1e-9) ? view : fail()
}

function readPlan(value: unknown, version: number): PlanData {
  const raw = object(value)
  const toSource = readView(raw.toSource, version)
  return {
    name: text(raw.name, 300),
    aspect: number(raw.aspect, 1 / MAX_ASPECT, MAX_ASPECT),
    width: number(raw.width, MIN_REFERENCE_WIDTH, MAX_REFERENCE_WIDTH),
    scaleSource: oneOf(raw.scaleSource, SCALE_SOURCES),
    measurements: list(raw.measurements, 5, readLine),
    scaleDraft: optional(raw.scaleDraft, entry => list(entry, 5, readLine)),
    imageDraft: optional(raw.imageDraft, readAdjustment),
    cornerDraft: optional(raw.cornerDraft, readCorners),
    step: oneOf(raw.step, GUIDE_STEPS),
    x: number(raw.x, -1e6, 1e6),
    z: number(raw.z, -1e6, 1e6),
    rotation: ((Math.round(number(raw.rotation, 0, 360) / 90) % 4) * 90),
    opacity: number(raw.opacity, 0, 1),
    toSource: isIdentity(toSource) ? IDENTITY : toSource,
    imageWidth: Math.round(number(raw.imageWidth, 1, MAX_TEXTURE_SIZE)),
    imageHeight: Math.round(number(raw.imageHeight, 1, MAX_TEXTURE_SIZE)),
  }
}

/** Checks stored or opened data; throws a ProjectError */
export function readProject(value: unknown): ProjectData {
  const raw = object(value)
  if (raw.app !== APP || typeof raw.v !== 'number') return fail()
  if (raw.v > PROJECT_VERSION) throw new ProjectError('newer')
  if (raw.v !== 1 && raw.v !== 2 && raw.v !== PROJECT_VERSION) return fail()
  // Older data is read as the current version and saved as such with the next change
  return { app: APP, v: PROJECT_VERSION, plan: readPlan(raw.plan, raw.v), session: optional(raw.session, readSession) }
}

export interface OpenedProject {
  plan: ReferencePlan
  session: FloorPlanEditorSession | null
}

/** Puts checked data and its image together; the guide starts closed, so the 3D view is not hidden after a reload */
export async function openProject(data: ProjectData, image: Blob): Promise<OpenedProject> {
  let decoded: { canvas: HTMLCanvasElement }
  try {
    decoded = await decodeReference(image)
  } catch {
    throw new ProjectError('unreadable')
  }
  const { imageWidth, imageHeight, ...fields } = data.plan
  const source = decoded.canvas
  const whole = isIdentity(fields.toSource) ? workingImage(source) : null
  const view = whole?.width === imageWidth && whole.height === imageHeight ? whole : renderImage(source, fields.toSource, imageWidth, imageHeight)
  if (!view) throw new ProjectError('unreadable')
  return {
    plan: { ...fields, id: uid('ref'), image: view, source, revision: 0, open: false, visible: true },
    session: data.session && { ...createFloorPlanEditorSession(), ...data.session },
  }
}

// ---- Files

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  let binary: string
  try {
    binary = atob(value)
  } catch {
    return fail()
  }
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** The source as a PNG. Encoding takes a moment and sources never change, so each one is encoded once. */
const encoded = new WeakMap<HTMLCanvasElement, Promise<Blob>>()
export function sourceBlob(source: HTMLCanvasElement): Promise<Blob> {
  let blob = encoded.get(source)
  if (!blob) {
    blob = new Promise((resolve, reject) => source.toBlob(result => (result ? resolve(result) : reject(new Error('encoding failed'))), 'image/png'))
    encoded.set(source, blob)
    blob.catch(() => encoded.delete(source))
  }
  return blob
}

export async function projectFile(plan: ReferencePlan, session: FloorPlanEditorSession | undefined): Promise<Blob> {
  const blob = await sourceBlob(plan.source)
  const source = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('reading failed'))
    reader.readAsDataURL(blob)
  })
  return new Blob([JSON.stringify({ ...projectData(plan, session), source })], { type: 'application/json' })
}

export async function readProjectFile(file: Blob): Promise<OpenedProject> {
  if (file.size > MAX_FILE) throw new ProjectError('unreadable')
  let raw: unknown
  try {
    raw = JSON.parse(await file.text())
  } catch {
    throw new ProjectError('unreadable')
  }
  const data = readProject(raw)
  const source = text((raw as Raw).source, Math.ceil(MAX_SOURCE * 4 / 3) + 100)
  if (!source.startsWith(PNG_PREFIX)) return fail()
  return openProject(data, new Blob([fromBase64(source.slice(PNG_PREFIX.length))], { type: 'image/png' }))
}
