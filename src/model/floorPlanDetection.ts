import { absorbLeftovers, closeLeaks, dropDoorsAlongWalls, interiorWindowsToDoors, trimOpenings, type DetectedPixels } from './floorPlanCleanup'
import { closeDoors } from './floorPlanDoors'
import { paintMask } from './floorPlanMask'
import { fillOutlinedWalls } from './floorPlanOutlines'
import { analyzeBackground, brightnessOf, darkWalls } from './floorPlanPolarity'
import { findRooms, windowsToOutside } from './floorPlanRooms'
import { findBoxedOpenings, measureRuns, removeObjects, scanWalls, type Scan } from './floorPlanScan'
import { paintStrokes, STROKE_KIND } from './floorPlanStrokes'
import { hexToRgb, matchWallColor } from './floorPlanWallColor'
import type { ReferencePlan } from './referencePlan'

export const SPACE_TYPES = ['indoor', 'garage', 'balcony', 'patio', 'garden', 'lawn'] as const
export type DetectedSpaceType = (typeof SPACE_TYPES)[number]
/** Roofless, without walls of its own */
export const isOutdoorSpace = (space: DetectedSpaceType) => space !== 'indoor' && space !== 'garage'

export interface DetectedRoom {
  id: number
  name?: string
  x: number
  y: number
  width: number
  height: number
  widthM: number
  depthM: number
  area: number
  confidence: number
  regionPath: string
  labelX: number
  labelY: number
  /** Set by the user or an outdoor boundary; without it the name decides (spaceOf) */
  spaceType?: DetectedSpaceType
  /** Home Assistant area chosen by the user, null for none; without it one may be suggested (floorPlanAreas.ts) */
  areaId?: string | null
  /** The user chose the type (an outdoor boundary also sets one, which a new detection may change) */
  typeSet?: boolean
  /** Merged rooms: number of path runs of each detected piece, in path order */
  pieceRuns?: number[]
  /** A new detection changed this region a lot: the user should check its name and type */
  unclear?: boolean
}

// Room names are typed in the user's language, so outdoor words cover the app's languages. Word edges use Unicode
// letters: JavaScript's \b only knows ASCII and would miss "jardín" or "bahçe".
const words = (list: string) => new RegExp(`(?<![\\p{L}\\p{N}])(${list})(?![\\p{L}\\p{N}])`, 'u')
const GARAGE_WORDS = words('garage|carport|garaje|cochera|autorimessa|garagem|garaż|garaj|гараж|ガレージ|車庫|차고|车库|車庫|गैराज')
const BALCONY_WORDS = words('balcony|balkon|balcón|balcone|balcon|balkonas|varanda|балкон[а-я]*|ベランダ|バルコニー|발코니|베란다|阳台|陽台|बालकनी')
const PATIO_WORDS = words('patio|terrace|deck|veranda|porch|terrasse|terraza|porche|terrazza|terras|terraço|taras|teras|террас[а-я]*|テラス|테라스|露台|टैरेस')
const LAWN_WORDS = words('lawn|grass|rasen|césped|pelouse|prato|gazon|gramado|relvado|trawnik|çim|çimen|газон|芝生|잔디|草坪|लॉन')
const GARDEN_WORDS = words('garden|yard|courtyard|backyard|garten|jardín|jardin|giardino|cortile|tuin|jardim|quintal|ogród|podwórze|bahçe|avlu|сад|двор|中庭|庭|정원|마당|花园|花園|院子|बगीचा|आंगन')

export function inferredSpaceType(name = ''): DetectedSpaceType {
  const value = name.toLocaleLowerCase()
  if (GARAGE_WORDS.test(value)) return 'garage'
  if (BALCONY_WORDS.test(value)) return 'balcony'
  if (PATIO_WORDS.test(value)) return 'patio'
  if (LAWN_WORDS.test(value)) return 'lawn'
  if (GARDEN_WORDS.test(value)) return 'garden'
  return 'indoor'
}

export const spaceOf = (room: Pick<DetectedRoom, 'spaceType' | 'name'>) => room.spaceType ?? inferredSpaceType(room.name)

export type BoundaryTool = 'wall' | 'outdoor' | 'door' | 'opening' | 'window' | 'erase' | 'virtual'
// All positions are normalized to the reference image, not the preview size.
export interface BoundaryEdit {
  tool: BoundaryTool
  from: { x: number; y: number }
  to: { x: number; y: number }
  thicknessM: number
}

// Group the actual detected regions, never their bounding rectangles.
// Physical wall removal is performed separately with the erase tool.
export function mergeDetectedRooms(first: DetectedRoom, second: DetectedRoom): DetectedRoom {
  const x = Math.min(first.x, second.x)
  const y = Math.min(first.y, second.y)
  const width = Math.max(first.x + first.width, second.x + second.width) - x
  const height = Math.max(first.y + first.height, second.y + second.height) - y
  const area = first.area + second.area
  const pieces = (room: DetectedRoom) => room.pieceRuns ?? [room.regionPath.split('M').length - 1]
  return {
    ...first, name: first.name ?? second.name, areaId: first.areaId === undefined ? second.areaId : first.areaId, pieceRuns: [...pieces(first), ...pieces(second)], x, y, width, height, area,
    widthM: width * first.widthM / first.width,
    depthM: height * first.depthM / first.height,
    confidence: area / (width * first.widthM / first.width * height * first.depthM / first.height),
    regionPath: `${first.regionPath} ${second.regionPath}`,
  }
}

export interface DetectionResult {
  rooms: DetectedRoom[]
  wallMask: string
  /** Enclosed regions left out as too small, too narrow or too irregular (specks under 0.3 m² are not counted) */
  skippedRegions?: number
  /** Their centers (normalized to the image) */
  skippedAt?: { x: number; y: number }[]
}
export interface DetectionOptions {
  threshold: number
  windowThreshold: number
  minWallLength: number
  minWallThickness: number
  maxDoorGap: number
  maxWindowGap: number
  minRoomArea: number
  maxRepairGap: number
  hatchRadius: number
  outlinedOpenings?: boolean
  neutralWallFilter?: boolean
  exteriorWindowsOnly?: boolean
  suppressDetachedObjects?: boolean
  hatchNoiseFilter?: boolean
  /** Walls are two thin lines without a filling (floorPlanOutlines.ts) */
  outlinedWalls?: boolean
  /** Whether walls are darker or lighter than the background; found from the image when not set */
  wallColor?: 'dark' | 'light'
  /** Color of the walls picked in the image (#rrggbb): decides what is a wall, whatever its brightness */
  wallHex?: string
}

export const DEFAULT_DETECTION_OPTIONS: DetectionOptions = {
  threshold: 100,
  windowThreshold: 200,
  minWallLength: 0.75,
  minWallThickness: 0.08,
  maxDoorGap: 1.4,
  maxWindowGap: 3.5,
  minRoomArea: 1.5,
  maxRepairGap: 0.12,
  hatchRadius: 0,
}
export type DetectionPreset =
  | 'detailed'
  | 'simple'
  | 'colored'
  | 'blueprint'
  | 'hatched'
  | 'outlined'
  | 'furnished'

export const DETECTION_PRESETS:
  Record<DetectionPreset, DetectionOptions> = {

  // Detailed black-and-white architectural drawings.
  detailed: {
    ...DEFAULT_DETECTION_OPTIONS,
    threshold: 110,
    windowThreshold: 185,
    minWallLength: 0.30,
    minWallThickness: 0.07,
    maxDoorGap: 0.80,
    maxRepairGap: 0.11,
    maxWindowGap: 3.50,
    minRoomArea: 1.50,
  },

  // Clean drawings with clearly defined walls.
  simple: {
    ...DEFAULT_DETECTION_OPTIONS,
    outlinedOpenings: true,
    threshold: 135,
    windowThreshold: 230,
    minWallLength: 0.75,
    minWallThickness: 0.08,
    maxDoorGap: 1.30,
    maxWindowGap: 5.00,
    minRoomArea: 1.50,
  },

  // Colored architectural floor plans.
  colored: {
    ...DEFAULT_DETECTION_OPTIONS,
    exteriorWindowsOnly: true,
    threshold: 120,
    windowThreshold: 160,
    minWallLength: 0.75,
    minWallThickness: 0.12,
    maxDoorGap: 0.80,
    maxWindowGap: 2.90,
    minRoomArea: 1.50,
  },

  // Detailed architectural blueprints.
  blueprint: {
    ...DEFAULT_DETECTION_OPTIONS,
    threshold: 175,
    windowThreshold: 180,
    minWallLength: 0.65,
    minWallThickness: 0.08,
    maxDoorGap: 0.90,
    maxWindowGap: 2.60,
    minRoomArea: 1.50,
  },

  // Cross-hatched walls need their small internal gaps filled first.
  hatched: {
    ...DEFAULT_DETECTION_OPTIONS,
    hatchNoiseFilter: true,
    suppressDetachedObjects: true,
    threshold: 130,
    windowThreshold: 130,
    minWallLength: 0.50,
    minWallThickness: 0.10,
    maxDoorGap: 1.00,
    maxWindowGap: 3.50,
    maxRepairGap: 0.20,
    hatchRadius: 2,
  },

  // Walls drawn as two thin lines: the space between them is filled first.
  outlined: {
    ...DEFAULT_DETECTION_OPTIONS,
    outlinedWalls: true,
    suppressDetachedObjects: true,
    threshold: 190,
    windowThreshold: 200,
    minWallLength: 0.30,
    minWallThickness: 0.07,
    maxDoorGap: 0.90,
    maxWindowGap: 3.50,
    maxRepairGap: 0.10,
  },

  // Photorealistic or heavily furnished drawings.
  // Experimental until image preprocessing is improved.
  furnished: {
    ...DEFAULT_DETECTION_OPTIONS,
    neutralWallFilter: true,
    exteriorWindowsOnly: true,
    suppressDetachedObjects: true,
    threshold: 90,
    windowThreshold: 150,
    minWallLength: 0.50,
    minWallThickness: 0.08,
    maxDoorGap: 1.00,
    maxWindowGap: 4.60,
    minRoomArea: 1.50,
  },
}

// Binary morphological closing: dilation followed by erosion. Separating
// each square operation into horizontal and vertical passes keeps the
// processing linear in image size. Only the structural mask is modified.
export function closeHatchGaps(
  mask: Uint8Array,
  width: number,
  height: number,
  radius: number,
): Uint8Array {
  const r = Number.isFinite(radius)
    ? Math.max(0, Math.min(6, Math.round(radius)))
    : 0
  if (!r || width < 1 || height < 1 || mask.length !== width * height) return mask

  function pass(input: Uint8Array, horizontal: boolean, dilate: boolean) {
    const output = new Uint8Array(input.length)
    const length = horizontal ? width : height
    const lines = horizontal ? height : width
    const step = horizontal ? 1 : width
    for (let line = 0; line < lines; line++) {
      const base = horizontal ? line * width : line
      let sum = 0
      for (let p = 0; p <= Math.min(r, length - 1); p++) {
        sum += input[base + p * step]
      }
      for (let p = 0; p < length; p++) {
        const count = Math.min(length - 1, p + r) - Math.max(0, p - r) + 1
        output[base + p * step] = (dilate ? sum > 0 : sum === count) ? 1 : 0
        if (p - r >= 0) sum -= input[base + (p - r) * step]
        if (p + r + 1 < length) sum += input[base + (p + r + 1) * step]
      }
    }
    return output
  }

  return pass(pass(pass(pass(mask, true, true), false, true), true, false), false, false)
}

export type RoomProblem = 'small' | 'narrow' | 'irregular'

/** Why a closed region is no room: too small, too narrow (a wall cavity) or too irregular. In metres; null when it is one. */
export function roomProblem(area: number, width: number, depth: number, fill: number, minRoomArea: number): RoomProblem | null {
  if (area < minRoomArea) return 'small'
  if (width < 0.6 || depth < 0.6) return 'narrow'
  return fill < 0.45 ? 'irregular' : null
}

/** Thinnest piece of wall beside a door (m) */
const BODY = 0.05

/** Detection works on at most this many pixels per side */
export const MAX_DETECTION_SIDE = 1024

export interface DetectionInput {
  /** RGBA, four bytes per pixel */
  pixels: Uint8ClampedArray
  width: number
  height: number
  /** Width of the image in metres */
  widthM: number
}

/** A detection result as plain data, so it can come from a worker */
export interface PixelDetection extends Pick<DetectionInput, 'width' | 'height' | 'widthM'> {
  rooms: DetectedRoom[]
  /** Colors of the wall mask, RGBA */
  mask: Uint8ClampedArray<ArrayBuffer>
  skippedAt: { x: number; y: number }[]
  /** How many of them have a door with a symbol: closets, too small to be rooms but found correctly */
  closets?: number
}

/** Pixels of the reference image at detection size, on white; null when there is nothing to detect */
export function readDetectionInput(plan: Pick<ReferencePlan, 'image' | 'width'>): DetectionInput | null {
  if (!Number.isFinite(plan.width) || plan.width <= 0 || plan.image.width <= 0 || plan.image.height <= 0) return null
  const scale = Math.min(1, MAX_DETECTION_SIDE / Math.max(plan.image.width, plan.image.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(plan.image.width * scale))
  canvas.height = Math.max(1, Math.round(plan.image.height * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(plan.image, 0, 0, canvas.width, canvas.height)
  return { pixels: ctx.getImageData(0, 0, canvas.width, canvas.height).data, width: canvas.width, height: canvas.height, widthM: plan.width }
}

/** The result as the rest of the app uses it, with the mask as an image address */
export function finishDetection({ rooms, mask, width, height, skippedAt }: PixelDetection): DetectionResult {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return { rooms: [], wallMask: '' }
  ctx.putImageData(new ImageData(mask, width, height), 0, 0)
  return { rooms, wallMask: canvas.toDataURL('image/png'), skippedRegions: skippedAt.length, skippedAt }
}

/** Detection on the page itself; the app uses floorPlanDetector.ts, which runs in the background */
export function detectFloorPlan(
  plan: Pick<ReferencePlan, 'image' | 'width'>,
  options: DetectionOptions = DEFAULT_DETECTION_OPTIONS,
  edits: readonly BoundaryEdit[] = [],
): DetectionResult {
  const input = readDetectionInput(plan)
  return input ? finishDetection(detectPixels(input, options, edits)) : { rooms: [], wallMask: '' }
}

/** What the drawing shows before anything is made of it */
function readDrawing({ pixels: original, width, height }: DetectionInput, options: DetectionOptions, metersPerPixel: number) {
  // Light walls on a dark background become dark walls on white, so every threshold below means the same
  const background = analyzeBackground(original)
  const picked = options.wallHex ? matchWallColor(original, hexToRgb(options.wallHex), background.color, options.threshold, options.hatchRadius > 0) : null
  const pixels = darkWalls(original, options.wallColor, background)
  const brightness = brightnessOf(pixels)
  const dark = new Uint8Array(width * height)
  const evidence = new Uint8Array(width * height)
  for (let i = 0; i < dark.length; i++) {
    const r = pixels[i * 4], g = pixels[i * 4 + 1], b = pixels[i * 4 + 2]
    // The exact value: the stored one is rounded, which matters right at a threshold
    const gray = r * 0.299 + g * 0.587 + b * 0.114
    const chroma = Math.max(r, g, b) - Math.min(r, g, b)
    const darkBlueFixture = options.neutralWallFilter && r < 110 && g < 125 && b < 160 && b > r + 10
    if (picked ? picked[i] : (gray <= options.threshold && (!options.neutralWallFilter || chroma <= 20)) || darkBlueFixture) dark[i] = 1
    if (gray <= options.windowThreshold && (!options.neutralWallFilter || chroma <= 25)) evidence[i] = 1
  }

  if (options.outlinedWalls) dark.set(fillOutlinedWalls(dark, width, height, metersPerPixel))
  if (options.hatchRadius > 0) dark.set(closeHatchGaps(dark, width, height, options.hatchRadius))
  // Then thin lines go, such as dimensions and parts of letters: the opposite of closing gaps
  if (options.hatchNoiseFilter && options.hatchRadius > 0) {
    const inverted = dark.map(value => 1 - value)
    dark.set(closeHatchGaps(inverted, width, height, 1).map(value => 1 - value))
  }
  return { brightness, dark, evidence }
}

/** Makes walls a little thicker, which closes gaps of single pixels */
function thicken(walls: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  const result = walls.slice()
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!walls[y * width + x]) continue
      for (let ny = Math.max(0, y - radius); ny <= Math.min(height - 1, y + radius); ny++) {
        for (let nx = Math.max(0, x - radius); nx <= Math.min(width - 1, x + radius); nx++) result[ny * width + nx] = 1
      }
    }
  }
  return result
}

/**
 * The detection itself, step by step; each step works on the results of the ones before, so their order matters. No
 * browser functions here: it also runs in a worker.
 */
export function detectPixels(input: DetectionInput, options: DetectionOptions, edits: readonly BoundaryEdit[] = []): PixelDetection {
  const { width, height, widthM } = input
  const metersPerPixel = widthM / width
  const { brightness, dark, evidence } = readDrawing(input, options, metersPerPixel)

  // Walls and first guesses of the openings
  const runs = measureRuns(dark, width, height)
  const scan: Scan = { width, height, metersPerPixel, options, dark, evidence, runs }
  const scanned = scanWalls(scan)
  if (options.outlinedOpenings) findBoxedOpenings(scan, scanned)
  if (options.suppressDetachedObjects) removeObjects(scan, scanned)

  // Corrections come after everything that closes gaps by itself: an erased place must stay open
  const radius = Math.min(3, Math.max(1, Math.round(0.025 / metersPerPixel)))
  const barrier = thicken(scanned.walls, width, height, radius)
  const manual = paintStrokes(edits, width, height, metersPerPixel)
  if (manual) for (let i = 0; i < barrier.length; i++) if (manual[i]) barrier[i] = manual[i] === STROKE_KIND.erase ? 0 : 1

  // What lies on both sides of a guess shows whether it makes sense
  const pixels: DetectedPixels = {
    width, height, metersPerPixel, manual, radius, barrier,
    structural: scanned.structural, windows: scanned.windows, doorways: scanned.doorways, repairs: scanned.repairs,
  }
  /** In pixels */
  const isRoom = (area: number, w: number, h: number) =>
    !roomProblem(area * metersPerPixel * metersPerPixel, w * metersPerPixel, h * metersPerPixel, area / (w * h), options.minRoomArea)
  // Drawn as dark as a wall and at least this thick both ways: also wall pieces that are too short to be found alone
  const bodySize = Math.max(2, Math.round(BODY / metersPerPixel))
  const body = dark.map((value, i) => (value && runs.horizontal[i] >= bodySize && runs.vertical[i] >= bodySize ? 1 : 0))
  const provenDoors = closeDoors(pixels, { gray: brightness, body })
  closeLeaks(pixels, evidence, dark, isRoom)
  absorbLeftovers(pixels, isRoom)
  trimOpenings(pixels)
  dropDoorsAlongWalls(pixels)
  interiorWindowsToDoors(pixels, isRoom)

  const { rooms, skippedAt, closets, exterior } = findRooms(pixels, provenDoors, isRoom)
  if (options.exteriorWindowsOnly) windowsToOutside(pixels, exterior)
  return {
    rooms: rooms.sort((a, b) => b.area - a.area),
    mask: paintMask(pixels, options.outlinedOpenings === true),
    width, height, widthM, skippedAt, closets,
  }
}
