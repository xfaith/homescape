import { absorbLeftovers, closeLeaks, dropDoorsAlongWalls, interiorWindowsToDoors, trimOpenings, type DetectedPixels } from './floorPlanCleanup'
import { closeDoors } from './floorPlanDoors'
import { fillOutlinedWalls } from './floorPlanOutlines'
import { analyzeBackground, darkOnLight } from './floorPlanPolarity'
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
/** Mask protocol: teal means a logical boundary, not a wall or an aperture. */
export const VIRTUAL_BOUNDARY_RGB = [20, 184, 166] as const
/** Orange marks a doorway. */
export const DOORWAY_RGB = [249, 115, 22] as const
/** Yellow is a user-requested native doorless wall opening. */
export const WALL_OPENING_RGB = [234, 179, 8] as const
/** Lime marks a physical boundary whose enclosed side defaults to a roofless patio. */
export const OUTDOOR_BOUNDARY_RGB = [132, 204, 22] as const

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

/** A door takes at least this much of a closet's outline (m) */
const CLOSET_DOOR = 0.4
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

/** The detection itself. No browser functions here: it also runs in a worker. */
export function detectPixels(
  { pixels: original, width, height, widthM }: DetectionInput,
  options: DetectionOptions,
  edits: readonly BoundaryEdit[] = [],
): PixelDetection {
  // Light walls on a dark background become dark walls on white, so every threshold below means the same
  const background = analyzeBackground(original)
  const picked = options.wallHex ? matchWallColor(original, hexToRgb(options.wallHex), background.color, options.threshold, options.hatchRadius > 0) : null
  const pixels = options.wallColor !== 'dark' && (options.wallColor === 'light' || background.dark) ? darkOnLight(original, background) : original
  const total = width * height

  const dark = new Uint8Array(total)
  const brightness = new Float32Array(total)
  const walls = new Uint8Array(total)
  const windowMask = new Uint8Array(total)
  const doorwayMask = new Uint8Array(total)
  const windowEvidence = new Uint8Array(total)
  const structuralWalls = new Uint8Array(total)
  const repairMask = new Uint8Array(total)
  // Unvalidated doorway candidates by orientation.
const horizontalDoorCandidates = new Uint8Array(total)
const verticalDoorCandidates = new Uint8Array(total)

  const metersPerPixel = widthM / width

  const minLength = Math.max(
    5,
    Math.round(options.minWallLength / metersPerPixel),
  )

  const maxGap = Math.max(
    0,
    Math.round(options.maxDoorGap / metersPerPixel),
  )
  const minThickness = Math.max(
  2,
  Math.ceil(options.minWallThickness / metersPerPixel),
  )
  const maxWindowGap = Math.max(
  0,
  Math.round(options.maxWindowGap / metersPerPixel),
)
  // Convert the image to a binary dark/light mask.
  for (let i = 0; i < total; i++) {
    const offset = i * 4

    const gray =
      pixels[offset] * 0.299 +
      pixels[offset + 1] * 0.587 +
      pixels[offset + 2] * 0.114
    brightness[i] = gray

    const chroma = Math.max(pixels[offset], pixels[offset + 1], pixels[offset + 2]) -
      Math.min(pixels[offset], pixels[offset + 1], pixels[offset + 2])
    const darkBlueFixture = options.neutralWallFilter && pixels[offset] < 110 &&
      pixels[offset + 1] < 125 && pixels[offset + 2] < 160 &&
      pixels[offset + 2] > pixels[offset] + 10
    if (picked ? picked[i] : (gray <= options.threshold && (!options.neutralWallFilter || chroma <= 20)) || darkBlueFixture) {
  dark[i] = 1
}

if (gray <= options.windowThreshold && (!options.neutralWallFilter || chroma <= 25)) {
  windowEvidence[i] = 1
}
  }

  if (options.outlinedWalls) dark.set(fillOutlinedWalls(dark, width, height, metersPerPixel))

  if (options.hatchRadius > 0) {
    dark.set(closeHatchGaps(dark, width, height, options.hatchRadius))
  }
  // Opening (erosion then dilation) removes single-pixel dimension strokes
  // and text fragments after the hatch gaps have been closed.
  if (options.hatchNoiseFilter && options.hatchRadius > 0) {
    const inverted = dark.map(v => 1 - v)
    dark.set(closeHatchGaps(inverted, width, height, 1).map(v => 1 - v))
  }

  // Measure consecutive dark pixels in each direction.
const horizontalThickness = new Uint16Array(total)
const verticalThickness = new Uint16Array(total)

// Horizontal thickness.
for (let y = 0; y < height; y++) {
  let x = 0

  while (x < width) {
    if (!dark[y * width + x]) {
      x++
      continue
    }

    const start = x

    while (x < width && dark[y * width + x]) {
      x++
    }

    const thickness = x - start

    for (let p = start; p < x; p++) {
      horizontalThickness[y * width + p] = thickness
    }
  }
}

// Vertical thickness.
for (let x = 0; x < width; x++) {
  let y = 0

  while (y < height) {
    if (!dark[y * width + x]) {
      y++
      continue
    }

    const start = y

    while (y < height && dark[y * width + x]) {
      y++
    }

    const thickness = y - start

    for (let p = start; p < y; p++) {
      verticalThickness[p * width + x] = thickness
    }
  }
}
// Look for thin lines running through a potential
// window opening between structural wall segments.
function hasWindowEvidence(
  from: number,
  to: number,
  indexAt: (position: number) => number,
  perpendicularStep: number,
): boolean {
  const gap = to - from + 1

  const minWindowGap = Math.max(
    3,
    Math.round(0.30 / metersPerPixel),
  )

  if (gap < minWindowGap || gap > maxWindowGap) {
    return false
  }

  const searchRadius = Math.min(
    12,
    Math.max(3, minThickness * 2),
  )

  const supportedOffsets: number[] = []

  // Measure continuous evidence at each fixed offset.
  for (
    let offset = -searchRadius;
    offset <= searchRadius;
    offset++
  ) {
    let supported = 0

    for (let p = from; p <= to; p++) {
      const base = indexAt(p)
      const index = base + offset * perpendicularStep

      if (index < 0 || index >= total) continue

      // Prevent wrapping across image boundaries.
      if (
        perpendicularStep === 1 &&
        Math.floor(index / width) !==
          Math.floor(base / width)
      ) continue

      if (windowEvidence[index]) {
        supported++
      }
    }

    if (supported / gap >= 0.65) {
      supportedOffsets.push(offset)
    }
  }

  // Identify separate bands of continuous evidence.
  const bands: { start: number; end: number }[] = []

  for (const offset of supportedOffsets) {
    const previous = bands[bands.length - 1]

    if (previous && offset === previous.end + 1) {
      previous.end = offset
    } else {
      bands.push({
        start: offset,
        end: offset,
      })
    }
  }

  // A window should have at least two distinct
  // parallel lines with a small separation.
  const maxSeparation = Math.max(
    3,
    Math.ceil(0.20 / metersPerPixel),
  )

  for (let i = 0; i < bands.length - 1; i++) {
    const first = bands[i]
    const second = bands[i + 1]

    const separation = second.start - first.end

    if (
      separation >= 2 &&
      separation <= maxSeparation
    ) {
      return true
    }
  }

  return false
}
// Determine whether a segment connects to a
// substantial perpendicular structural wall.
function hasStructuralAnchor(
  from: number,
  to: number,
  indexAt: (position: number) => number,
  thicknessMask: Uint16Array,
): boolean {
  const length = to - from + 1

  // A sufficiently long wall is already a valid anchor.
  if (length >= minLength) return true

  // Short segments can also be valid if they
  // connect to a perpendicular structural wall.
  for (let p = from; p <= to; p++) {
    const index = indexAt(p)

    if (thicknessMask[index] >= minLength) {
      return true
    }
  }

  return false
}
  // Detect long horizontal and vertical segments.
function scanLine(
  length: number,
  indexAt: (position: number) => number,
  thicknessMask: Uint16Array,
  perpendicularStep: number,
) {
  const segments: [number, number][] = []

  let start = -1

  const minAnchorLength = Math.max(
    2,
    Math.ceil(minThickness * 0.65),
  )

  const minDoorGap = Math.max(
    2,
    Math.round(0.35 / metersPerPixel),
  )

  // Identify structural wall segments.
  for (let p = 0; p <= length; p++) {
    const occupied =
      p < length &&
      dark[indexAt(p)] === 1 &&
      thicknessMask[indexAt(p)] >= minThickness

    if (occupied && start === -1) {
      start = p
    }

    if (!occupied && start !== -1) {
      const segmentLength = p - start

      if (segmentLength >= minAnchorLength) {
        segments.push([start, p - 1])
      }

      start = -1
    }
  }

  // Preserve structural walls and reconstruct openings.
  for (let i = 0; i < segments.length; i++) {
    const [from, to] = segments[i]

    const currentAnchor = hasStructuralAnchor(
      from,
      to,
      indexAt,
      thicknessMask,
    )

    if (to - from + 1 >= minLength) {
  for (let p = from; p <= to; p++) {
    const index = indexAt(p)

    walls[index] = 1
    structuralWalls[index] = 1
  }
}

    const next = segments[i + 1]

    if (!next) continue

    const gapStart = to + 1
    const gapEnd = next[0] - 1
    const gapLength = gapEnd - gapStart + 1

    if (gapLength <= 0) continue

    const nextAnchor = hasStructuralAnchor(
      next[0],
      next[1],
      indexAt,
      thicknessMask,
    )

    // Check for window evidence first.
    const minWindowAnchor = Math.max(
  2,
  Math.round(0.12 / metersPerPixel),
)

const isWindow =
  gapLength <= maxWindowGap &&
  to - from + 1 >= minWindowAnchor &&
  next[1] - next[0] + 1 >= minWindowAnchor &&
  (currentAnchor || nextAnchor) &&
  hasWindowEvidence(
    gapStart,
    gapEnd,
    indexAt,
    perpendicularStep,
  )

    if (isWindow) {
      // Preserve both window anchors.
      for (let p = from; p <= to; p++) {
        walls[indexAt(p)] = 1
      }

      for (let p = next[0]; p <= next[1]; p++) {
        walls[indexAt(p)] = 1
      }

      // Reconstruct the window.
      for (let p = gapStart; p <= gapEnd; p++) {
        const index = indexAt(p)

        walls[index] = 1
        windowMask[index] = 1
      }

      continue
    }

    // Recognize a potential doorway between
    // two valid structural wall anchors.
    const isDoorway =
      gapLength >= minDoorGap &&
      gapLength <= maxGap &&
      currentAnchor &&
      nextAnchor

if (isDoorway) {
  // Record potential doorways without modifying
  // the actual wall boundaries yet.
  const candidates =
    perpendicularStep === width
      ? horizontalDoorCandidates
      : verticalDoorCandidates

  for (let p = gapStart; p <= gapEnd; p++) {
    const index = indexAt(p)

    candidates[index] = 1
  }
}
  }
}

// Horizontal walls must have sufficient vertical thickness.
for (let y = 0; y < height; y++) {
  scanLine(
    width,
    x => y * width + x,
    verticalThickness,
    width,
  )
}

// Vertical walls must have sufficient horizontal thickness.
for (let x = 0; x < width; x++) {
  scanLine(
    height,
    y => y * width + x,
    horizontalThickness,
    1,
  )
}
// Consolidate overlapping doorway candidates and
// reject candidates that cover excessive floor area.
function consolidateDoorways(
  candidates: Uint8Array,
  horizontal: boolean,
) {
  const queue = new Int32Array(total)

  const maxDoorThickness = Math.max(
    3,
    Math.ceil(0.30 / metersPerPixel),
  )

  for (let start = 0; start < total; start++) {
    if (!candidates[start]) continue

    let head = 0
    let tail = 0

    let minX = width
    let minY = height
    let maxX = 0
    let maxY = 0

    queue[tail++] = start
    candidates[start] = 0

    function enqueue(index: number) {
      if (
        index < 0 ||
        index >= total ||
        !candidates[index]
      ) return

      candidates[index] = 0
      queue[tail++] = index
    }

    // Group connected doorway candidate pixels.
    while (head < tail) {
      const index = queue[head++]

      const x = index % width
      const y = Math.floor(index / width)

      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x)
      maxY = Math.max(maxY, y)

      if (x > 0) enqueue(index - 1)
      if (x < width - 1) enqueue(index + 1)
      if (y > 0) enqueue(index - width)
      if (y < height - 1) enqueue(index + width)
    }

    const spanX = maxX - minX + 1
    const spanY = maxY - minY + 1

    const openingLength = horizontal
      ? spanX
      : spanY

    const openingThickness = horizontal
      ? spanY
      : spanX

    const lengthM =
      openingLength * metersPerPixel

    // Reject oversized and unusually thick openings.
    if (lengthM < 0.35) continue

    if (
      openingLength >
      maxGap + minThickness
    ) continue

    if (
      openingThickness > maxDoorThickness
    ) continue

    // A doorway should be longer than it is thick.
    if (
      openingLength <
      openingThickness * 1.5
    ) continue

    // Accept the validated doorway boundary.
    for (let i = 0; i < tail; i++) {
      const index = queue[i]

      walls[index] = 1

      if (
        !structuralWalls[index] &&
        !windowMask[index]
      ) {
        doorwayMask[index] = 1
      }
    }
  }
}

consolidateDoorways(
  horizontalDoorCandidates,
  true,
)

consolidateDoorways(
  verticalDoorCandidates,
  false,
)
// Repair small discontinuities between detected
// wall segments and reconstructed openings.
function repairWallGaps() {
  const maxRepair = Math.max(
    0,
    Math.round(
      options.maxRepairGap / metersPerPixel,
    ),
  )

  if (maxRepair === 0) return

  // Use a snapshot to prevent repairs from
  // creating additional repair candidates.
  const source = walls.slice()

  function repairLine(
    length: number,
    indexAt: (position: number) => number,
  ) {
    let previousWall = -1

    for (let p = 0; p < length; p++) {
      const index = indexAt(p)

      if (!source[index]) continue

      if (previousWall >= 0) {
        const gap = p - previousWall - 1

        if (gap > 0 && gap <= maxRepair) {
          for (
            let q = previousWall + 1;
            q < p;
            q++
          ) {
            const repairIndex = indexAt(q)

            if (source[repairIndex]) continue

            walls[repairIndex] = 1
            repairMask[repairIndex] = 1
          }
        }
      }

      previousWall = p
    }
  }

  // Repair horizontal discontinuities.
  for (let y = 0; y < height; y++) {
    repairLine(
      width,
      x => y * width + x,
    )
  }

  // Repair vertical discontinuities.
  for (let x = 0; x < width; x++) {
    repairLine(
      height,
      y => y * width + x,
    )
  }
}

repairWallGaps()

// Simple diagrams often draw openings as enclosed white rectangles inside
// thick black walls. The wall scanner sees the two black rails as walls,
// so detect the enclosed slots separately without changing room topology.
function classifyOutlinedWindows() {
  const seen = new Uint8Array(total)
  const queue = new Int32Array(total)
  for (let start = 0; start < total; start++) {
    if (dark[start] || seen[start]) continue
    let head = 0, tail = 1
    let minX = width, minY = height, maxX = 0, maxY = 0
    let doorPixels = 0
    queue[0] = start
    seen[start] = 1
    function add(index: number) {
      if (dark[index] || seen[index]) return
      seen[index] = 1
      queue[tail++] = index
    }
    while (head < tail) {
      const index = queue[head++]
      const x = index % width, y = Math.floor(index / width)
      minX = Math.min(minX, x); maxX = Math.max(maxX, x)
      minY = Math.min(minY, y); maxY = Math.max(maxY, y)
      if (doorwayMask[index]) doorPixels++
      if (x > 0) add(index - 1)
      if (x < width - 1) add(index + 1)
      if (y > 0) add(index - width)
      if (y < height - 1) add(index + width)
    }
    if (minX === 0 || minY === 0 || maxX === width - 1 || maxY === height - 1) continue
    const a = maxX - minX + 1, b = maxY - minY + 1
    const long = Math.max(a, b), short = Math.min(a, b)
    if (short < 2 || long < short * 3 || long > maxWindowGap || long * metersPerPixel < 0.30) continue
    if (tail < a * b * 0.9) continue

    // A swinging door has a perpendicular leaf extending from one end
    // of the slot. Look beyond the wall rails at both ends and both sides.
    // Use proportions of the opening, so calibration cannot turn doors
    // into windows merely by changing the reference width.
    const horizontal = a >= b
    const alongStart = horizontal ? minX : minY
    const alongEnd = horizontal ? maxX : maxY
    const crossStart = horizontal ? minY : minX
    const crossEnd = horizontal ? maxY : maxX
    const reach = Math.max(5, Math.floor(long * 0.65))
    const tolerance = Math.max(2, Math.round(short * 0.55))
    let swing = false
    for (const end of [alongStart, alongEnd]) {
      for (const side of [-1, 1]) {
        for (let offset = -tolerance; offset <= tolerance; offset++) {
          let count = 0
          for (let step = short + 2; step < short + 2 + reach; step++) {
            const along = end + offset
            const cross = (side < 0 ? crossStart : crossEnd) + side * step
            const x = horizontal ? along : cross
            const y = horizontal ? cross : along
            if (x >= 0 && x < width && y >= 0 && y < height && dark[y * width + x]) count++
          }
          if (count >= reach * 0.7) swing = true
        }
      }
    }
    const isDoor = swing || doorPixels > tail * 0.1
    if (!isDoor && long < short * 5) continue
    for (let i = 0; i < tail; i++) {
      const index = queue[i]
      windowMask[index] = isDoor ? 0 : 1
      doorwayMask[index] = isDoor ? 1 : 0
      structuralWalls[index] = 0
      walls[index] = 1
    }
  }
}

if (options.outlinedOpenings) classifyOutlinedWindows()

// Isolated dark objects (e.g. kitchen islands) are not connected to the
// structural wall network. Only suppress small detached components in
// presets where this assumption is appropriate (furnished and hatched).
if (options.suppressDetachedObjects) {
  const seen = new Uint8Array(total)
  const queue = new Int32Array(total)
  for (let start = 0; start < total; start++) {
    if (!walls[start] || seen[start]) continue
    let head = 0, tail = 1
    let minX = width, minY = height, maxX = 0, maxY = 0
    queue[0] = start; seen[start] = 1
    function add(index: number) {
      if (!walls[index] || seen[index]) return
      seen[index] = 1; queue[tail++] = index
    }
    while (head < tail) {
      const index = queue[head++]
      const x = index % width, y = Math.floor(index / width)
      minX = Math.min(minX, x); maxX = Math.max(maxX, x)
      minY = Math.min(minY, y); maxY = Math.max(maxY, y)
      if (x > 0) add(index - 1)
      if (x < width - 1) add(index + 1)
      if (y > 0) add(index - width)
      if (y < height - 1) add(index + width)
    }
    if (Math.max(maxX-minX+1,maxY-minY+1)*metersPerPixel > 3) continue
    for (let i = 0; i < tail; i++) {
      const index = queue[i]
      walls[index] = structuralWalls[index] = windowMask[index] = doorwayMask[index] = repairMask[index] = 0
    }
  }
}
  // Expand walls slightly to close small pixel gaps.
  const expanded = walls.slice()

  const radius = Math.min(
    3,
    Math.max(1, Math.round(0.025 / metersPerPixel)),
  )

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!walls[y * width + x]) continue

      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          const nx = x + dx
          const ny = y + dy

          if (
            nx >= 0 && nx < width &&
            ny >= 0 && ny < height
          ) {
            expanded[ny * width + nx] = 1
          }
        }
      }
    }
  }

  // Draw manual corrections AFTER automatic expansion and repairs so an
  // erase cannot be silently filled again. Physical boundary kinds close
  // the room-segmentation mask; the classification is retained separately.
  const manual = paintStrokes(edits, width, height, metersPerPixel)
  if (manual) {
    for (let index = 0; index < total; index++) if (manual[index]) expanded[index] = manual[index] === STROKE_KIND.erase ? 0 : 1
  }

  /** In pixels */
  const isRoom = (area: number, w: number, h: number) =>
    !roomProblem(area * metersPerPixel * metersPerPixel, w * metersPerPixel, h * metersPerPixel, area / (w * h), options.minRoomArea)
  // What lies on both sides of a guess shows whether it makes sense
  const guesses: DetectedPixels = {
    width, height, metersPerPixel, manual, radius,
    barrier: expanded, structural: structuralWalls, windows: windowMask, doorways: doorwayMask, repairs: repairMask,
  }
  // Drawn as dark as a wall and at least this thick both ways: also wall pieces that are too short to be found alone
  const bodySize = Math.max(2, Math.round(BODY / metersPerPixel))
  const body = dark.map((value, i) => (value && horizontalThickness[i] >= bodySize && verticalThickness[i] >= bodySize ? 1 : 0))
  const provenDoors = closeDoors(guesses, { gray: brightness, body })
  closeLeaks(guesses, windowEvidence, dark, isRoom)
  absorbLeftovers(guesses, isRoom)
  trimOpenings(guesses)
  dropDoorsAlongWalls(guesses)
  interiorWindowsToDoors(guesses, isRoom)

  // Find connected open areas.
  const visited = new Uint8Array(total)
  const exterior = new Uint8Array(total)
  const queue = new Int32Array(total)

  const rooms: DetectedRoom[] = []
  const skippedAt: { x: number; y: number }[] = []
  let closets = 0

  for (let start = 0; start < total; start++) {
    if (visited[start] || expanded[start]) continue

    let head = 0
    let tail = 0

    let minX = width
    let minY = height
    let maxX = 0
    let maxY = 0

    let outside = false
    let outdoorBoundary = false

    queue[tail++] = start
    visited[start] = 1

    function enqueue(index: number) {
      if (
        index < 0 ||
        index >= total ||
        visited[index] ||
        expanded[index]
      ) return

      visited[index] = 1
      queue[tail++] = index
    }

    while (head < tail) {
      const index = queue[head++]

      const x = index % width
      const y = Math.floor(index / width)

      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x)
      maxY = Math.max(maxY, y)

      if (
        x === 0 ||
        x === width - 1 ||
        y === 0 ||
        y === height - 1
      ) {
        outside = true
      }

      if (x > 0) enqueue(index - 1)
      if (x < width - 1) enqueue(index + 1)
      if (y > 0) enqueue(index - width)
      if (y < height - 1) enqueue(index + width)
      // The exterior background is discarded, so only the enclosed side of a
      // lime boundary becomes a detected outdoor region.
      if (manual && [x > 0 ? index - 1 : -1, x < width - 1 ? index + 1 : -1, y > 0 ? index - width : -1, y < height - 1 ? index + width : -1].some(next => next >= 0 && manual[next] === 7)) outdoorBoundary = true
    }

    // Exclude the background outside the house.
    if (outside) {
      if (options.exteriorWindowsOnly) {
        for (let i = 0; i < tail; i++) exterior[queue[i]] = 1
      }
      continue
    }

    const roomWidth = maxX - minX + 1
    const roomHeight = maxY - minY + 1

    const widthM = roomWidth * metersPerPixel
    const depthM = roomHeight * metersPerPixel

    const area =
      tail * metersPerPixel * metersPerPixel

    const fill =
      tail / (roomWidth * roomHeight)

    // Reject tiny spaces and narrow wall cavities.
    if (!isRoom(tail, roomWidth, roomHeight)) {
      if (area >= 0.3) {
        skippedAt.push({ x: (minX + maxX + 1) / 2 / width, y: (minY + maxY + 1) / 2 / height })
        const reach = radius + 2
        let beside = 0
        for (let i = 0; i < tail; i++) {
          const x = queue[i] % width, y = Math.floor(queue[i] / width)
          if ((x >= reach && provenDoors[queue[i] - reach]) || (x < width - reach && provenDoors[queue[i] + reach]) || (y >= reach && provenDoors[queue[i] - reach * width]) || (y < height - reach && provenDoors[queue[i] + reach * width])) beside++
        }
        if (beside * metersPerPixel >= CLOSET_DOOR) closets++
      }
      continue
    }

    // Preserve the actual floor region as horizontal runs.
const indices = queue.slice(0, tail)
indices.sort()

const pathParts: string[] = []

const scaleX = 1000 / width
const scaleY = 1000 / height

let labelX = (minX + maxX) / 2
let labelY = (minY + maxY) / 2

const centerX = labelX
const centerY = labelY

let closest = Infinity

for (let i = 0; i < indices.length;) {
  const index = indices[i]

  const row = Math.floor(index / width)
  const startX = index % width

  let endX = startX

  i++

  while (i < indices.length) {
    const next = indices[i]

    if (
      Math.floor(next / width) !== row ||
      next % width !== endX + 1
    ) break

    endX++
    i++
  }

  const x = startX * scaleX
  const y = row * scaleY

  const runWidth =
    (endX - startX + 1) * scaleX

  pathParts.push(
    `M${x} ${y}h${runWidth}v${scaleY}h${-runWidth}Z`,
  )

  // Keep the room label inside the detected region.
  const candidateX = Math.max(
    startX,
    Math.min(endX, centerX),
  )

  const distance = Math.hypot(
    candidateX - centerX,
    row - centerY,
  )

  if (distance < closest) {
    closest = distance
    labelX = candidateX
    labelY = row
  }
}

const regionPath = pathParts.join(' ')

rooms.push({
  id: rooms.length + 1,

  x: minX / width,
  y: minY / height,

  width: roomWidth / width,
  height: roomHeight / height,

  widthM,
  depthM,
  area,

  confidence: fill,

  regionPath,
  labelX: (labelX + 0.5) / width,
  labelY: (labelY + 0.5) / height,
  ...(outdoorBoundary ? { spaceType: 'patio' as const } : {}),
})
  }

  // Interior glazing is possible, but these presets prefer conservative
  // classification. Retain enclosure boundaries as repairs when a
  // guessed window has no nearby exterior space.
  if (options.exteriorWindowsOnly) {
    const reach = Math.max(2, Math.min(40, Math.ceil(0.35 / metersPerPixel)))
    const maxSolidRail = Math.max(2, Math.round(0.06 / metersPerPixel))
    const originalWindows = windowMask.slice()
    for (let i = 0; i < total; i++) {
      if (!windowMask[i]) continue
      const x = i % width, y = Math.floor(i / width)
      let outside = false
      for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
        let solid = 0
        for (let s = 1; s <= reach; s++) {
          const nx = x + dx*s, ny = y + dy*s
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) break
          const next = ny*width+nx
          if (structuralWalls[next] && !originalWindows[next]) solid++
          if (solid > maxSolidRail) break
          if (exterior[next]) { outside = true; break }
        }
        if (outside) break
      }
      if (!outside) { windowMask[i] = 0; repairMask[i] = 1 }
    }
  }
  // Generate a transparent image of the detected wall mask.
  const mask = new Uint8ClampedArray(total * 4)

  for (let i = 0; i < total; i++) {
    if (!expanded[i]) continue

    const offset = i * 4

const correction = manual?.[i] ?? 0
if (correction === 1 || correction === 2 || correction === 3 || correction === 5 || correction === 6 || correction === 7) {
  const color = correction === 1 ? [239, 68, 68] : correction === 2 ? [249, 115, 22] : correction === 3 ? [59, 130, 246] : correction === 6 ? WALL_OPENING_RGB : correction === 7 ? OUTDOOR_BOUNDARY_RGB : VIRTUAL_BOUNDARY_RGB
  mask[offset] = color[0]
  mask[offset + 1] = color[1]
  mask[offset + 2] = color[2]
} else if (structuralWalls[i] && !(options.outlinedOpenings && windowMask[i])) {
  // Red: structural walls.
  mask[offset] = 239
  mask[offset + 1] = 68
  mask[offset + 2] = 68

} else if (windowMask[i]) {
  // Blue: inferred windows.
  mask[offset] = 59
  mask[offset + 1] = 130
  mask[offset + 2] = 246

} else if (doorwayMask[i]) {
  // Orange: inferred doorways.
  mask[offset] = 249
  mask[offset + 1] = 115
  mask[offset + 2] = 22

} else if (repairMask[i]) {
  // Purple: repaired wall gaps.
  mask[offset] = 168
  mask[offset + 1] = 85
  mask[offset + 2] = 247

} else {
  // Red: remaining wall boundaries.
  mask[offset] = 239
  mask[offset + 1] = 68
  mask[offset + 2] = 68
}

mask[offset + 3] = 210
  }

return {
  rooms: rooms.sort((a, b) => b.area - a.area),
  mask,
  width,
  height,
  widthM,
  skippedAt,
  closets,
}
}
