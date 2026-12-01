import type { DetectionOptions } from './floorPlanDetection'
import { floodFill } from './floorPlanFlood'

/*
 * Finds walls in the dark parts of a drawing, line by line, and guesses the openings between them: gaps with thin lines
 * are windows, other gaps between two walls can be doors. Later steps correct these guesses (floorPlanDoors.ts,
 * floorPlanCleanup.ts). Pure pixel work for the worker.
 */

/** Narrowest window and doorway (m) */
const MIN_WINDOW = 0.3
const MIN_DOORWAY = 0.35
/** Wall needed on both sides of a window (m) */
const WINDOW_ANCHOR = 0.12
/** Share of a window that its lines cover, and the widest distance between two of them (m) */
const LINE_DRAWN = 0.65
const LINE_APART = 0.2
/** Deepest doorway (m) */
const MAX_DOORWAY_DEPTH = 0.3
/** Walls that are connected to nothing and at most this large (m) are objects, such as a kitchen island */
const MAX_OBJECT = 3

/** How many dark pixels follow each other through every pixel, in both directions */
export interface DarkRuns {
  horizontal: Uint16Array
  vertical: Uint16Array
}

export interface Scan {
  width: number
  height: number
  metersPerPixel: number
  options: DetectionOptions
  /** As dark as a wall */
  dark: Uint8Array
  /** Possible lines of a window */
  evidence: Uint8Array
  runs: DarkRuns
}

export interface ScannedWalls {
  /** Everything that separates areas */
  walls: Uint8Array
  /** Walls that are drawn */
  structural: Uint8Array
  windows: Uint8Array
  doorways: Uint8Array
  repairs: Uint8Array
}

/** The index of every pixel on a line */
type Line = (position: number) => number

export function measureRuns(dark: Uint8Array, width: number, height: number): DarkRuns {
  const measure = (lines: number, length: number, at: (line: number, position: number) => number) => {
    const result = new Uint16Array(width * height)
    for (let line = 0; line < lines; line++) {
      for (let p = 0; p < length; p++) {
        if (!dark[at(line, p)]) continue
        const start = p
        while (p < length && dark[at(line, p)]) p++
        for (let q = start; q < p; q++) result[at(line, q)] = p - start
      }
    }
    return result
  }
  return {
    horizontal: measure(height, width, (y, x) => y * width + x),
    vertical: measure(width, height, (x, y) => y * width + x),
  }
}

/** Sizes of the plan type in pixels */
function sizesOf({ metersPerPixel, options }: Scan) {
  const pixels = (meters: number, least: number) => Math.max(least, Math.round(meters / metersPerPixel))
  return {
    minLength: pixels(options.minWallLength, 5),
    minThickness: Math.max(2, Math.ceil(options.minWallThickness / metersPerPixel)),
    maxGap: pixels(options.maxDoorGap, 0),
    maxWindowGap: pixels(options.maxWindowGap, 0),
    maxRepair: pixels(options.maxRepairGap, 0),
    minWindow: pixels(MIN_WINDOW, 3),
    minDoorway: pixels(MIN_DOORWAY, 2),
    windowAnchor: pixels(WINDOW_ANCHOR, 2),
    lineApart: Math.max(3, Math.ceil(LINE_APART / metersPerPixel)),
  }
}

type Sizes = ReturnType<typeof sizesOf>

/** Whether at least two thin lines with a little space between them run along a whole gap. `across` is the step to the next line. */
function hasWindowLines({ width, height, evidence }: Scan, { minWindow, maxWindowGap, minThickness, lineApart }: Sizes, from: number, to: number, at: Line, across: number): boolean {
  const gap = to - from + 1
  if (gap < minWindow || gap > maxWindowGap) return false
  const total = width * height
  const reach = Math.min(12, Math.max(3, minThickness * 2))
  /** Neighboring drawn lines are one */
  const bands: { start: number; end: number }[] = []
  for (let offset = -reach; offset <= reach; offset++) {
    let drawn = 0
    for (let p = from; p <= to; p++) {
      const base = at(p), index = base + offset * across
      if (index < 0 || index >= total) continue
      // Not past the edge of the image into another row
      if (across === 1 && Math.floor(index / width) !== Math.floor(base / width)) continue
      if (evidence[index]) drawn++
    }
    if (drawn / gap < LINE_DRAWN) continue
    const previous = bands[bands.length - 1]
    if (previous && offset === previous.end + 1) previous.end = offset
    else bands.push({ start: offset, end: offset })
  }
  return bands.some((band, i) => {
    const apart = i > 0 ? band.start - bands[i - 1].end : 0
    return apart >= 2 && apart <= lineApart
  })
}

/** Closes small gaps between everything found so far. A repair never leads to another one. */
function repairGaps({ width, height }: Scan, { walls, repairs }: ScannedWalls, maxRepair: number): void {
  if (maxRepair === 0) return
  const source = walls.slice()
  const repairLine = (length: number, at: Line) => {
    let previous = -1
    for (let p = 0; p < length; p++) {
      if (!source[at(p)]) continue
      const gap = p - previous - 1
      if (previous >= 0 && gap > 0 && gap <= maxRepair) for (let q = previous + 1; q < p; q++) walls[at(q)] = repairs[at(q)] = 1
      previous = p
    }
  }
  for (let y = 0; y < height; y++) repairLine(width, x => y * width + x)
  for (let x = 0; x < width; x++) repairLine(height, y => y * width + x)
}

/** Walls and first guesses of the openings */
export function scanWalls(scan: Scan): ScannedWalls {
  const { width, height, metersPerPixel, dark, runs } = scan
  const total = width * height
  const sizes = sizesOf(scan)
  const { minLength, minThickness, maxGap, maxWindowGap, minDoorway, windowAnchor } = sizes
  const minAnchor = Math.max(2, Math.ceil(minThickness * 0.65))
  const found: ScannedWalls = {
    walls: new Uint8Array(total), structural: new Uint8Array(total), windows: new Uint8Array(total),
    doorways: new Uint8Array(total), repairs: new Uint8Array(total),
  }
  const { walls, structural, windows, doorways } = found

  /** `thickness` is measured across the line; possible doorways go to `candidates` */
  const scanLine = (length: number, at: Line, thickness: Uint16Array, across: number, candidates: Uint8Array) => {
    const segments: [from: number, to: number][] = []
    let start = -1
    for (let p = 0; p <= length; p++) {
      const solid = p < length && dark[at(p)] === 1 && thickness[at(p)] >= minThickness
      if (solid && start === -1) start = p
      if (!solid && start !== -1) {
        if (p - start >= minAnchor) segments.push([start, p - 1])
        start = -1
      }
    }
    /** A long wall, or a short piece that a long wall crosses */
    const anchored = ([from, to]: [from: number, to: number]) => {
      if (to - from + 1 >= minLength) return true
      for (let p = from; p <= to; p++) if (thickness[at(p)] >= minLength) return true
      return false
    }

    for (let i = 0; i < segments.length; i++) {
      const [from, to] = segments[i]
      if (to - from + 1 >= minLength) for (let p = from; p <= to; p++) walls[at(p)] = structural[at(p)] = 1
      if (i + 1 === segments.length) break
      const [nextFrom, nextTo] = segments[i + 1]
      const gapFrom = to + 1, gapTo = nextFrom - 1, gap = gapTo - gapFrom + 1
      if (gap <= 0) continue
      const here = anchored(segments[i]), there = anchored(segments[i + 1])
      const isWindow = gap <= maxWindowGap && to - from + 1 >= windowAnchor && nextTo - nextFrom + 1 >= windowAnchor
        && (here || there) && hasWindowLines(scan, sizes, gapFrom, gapTo, at, across)
      if (isWindow) {
        for (let p = from; p <= nextTo; p++) walls[at(p)] = 1
        for (let p = gapFrom; p <= gapTo; p++) windows[at(p)] = 1
      } else if (gap >= minDoorway && gap <= maxGap && here && there) {
        // Only together with the lines beside it can it have the shape of a door
        for (let p = gapFrom; p <= gapTo; p++) candidates[at(p)] = 1
      }
    }
  }

  const flood = floodFill(width, height)
  const maxDepth = Math.max(3, Math.ceil(MAX_DOORWAY_DEPTH / metersPerPixel))
  /** Keeps the possible doorways that have the size and shape of a door */
  const acceptDoorways = (candidates: Uint8Array, horizontal: boolean) => {
    const take = (index: number) => {
      if (!candidates[index]) return false
      candidates[index] = 0
      return true
    }
    for (let start = 0; start < total; start++) {
      const area = flood(start, take)
      if (!area) continue
      const w = area.x1 - area.x0 + 1, h = area.y1 - area.y0 + 1
      const length = horizontal ? w : h, depth = horizontal ? h : w
      if (length * metersPerPixel < MIN_DOORWAY || length > maxGap + minThickness || depth > maxDepth || length < depth * 1.5) continue
      for (const index of area.cells) {
        walls[index] = 1
        if (!structural[index] && !windows[index]) doorways[index] = 1
      }
    }
  }

  // A horizontal wall needs its thickness from top to bottom, a vertical one from left to right
  const inRows = new Uint8Array(total), inColumns = new Uint8Array(total)
  for (let y = 0; y < height; y++) scanLine(width, x => y * width + x, runs.vertical, width, inRows)
  for (let x = 0; x < width; x++) scanLine(height, y => y * width + x, runs.horizontal, 1, inColumns)
  acceptDoorways(inRows, true)
  acceptDoorways(inColumns, false)
  repairGaps(scan, found, sizes.maxRepair)
  return found
}

/**
 * Simple drawings often show openings as narrow white boxes inside thick walls. Both edges of such a box look like walls,
 * so the boxes are found separately. They stay closed, so the rooms do not change. A leaf beyond the wall, at one end of
 * the box, makes it a door. Only proportions count there: a wrong scale must not turn doors into windows.
 */
export function findBoxedOpenings(scan: Scan, { walls, structural, windows, doorways }: ScannedWalls): void {
  const { width, height, metersPerPixel, dark } = scan
  const { maxWindowGap } = sizesOf(scan)
  const seen = new Uint8Array(dark.length)
  const flood = floodFill(width, height)
  const take = (index: number) => {
    if (dark[index] || seen[index]) return false
    seen[index] = 1
    return true
  }
  for (let start = 0; start < dark.length; start++) {
    const area = flood(start, take)
    if (!area || area.edge) continue
    const { cells, x0, y0, x1, y1 } = area
    const w = x1 - x0 + 1, h = y1 - y0 + 1
    const long = Math.max(w, h), short = Math.min(w, h)
    if (short < 2 || long < short * 3 || long > maxWindowGap || long * metersPerPixel < 0.30) continue
    if (cells.length < w * h * 0.9) continue

    const horizontal = w >= h
    const ends = horizontal ? [x0, x1] : [y0, y1], faces = horizontal ? [y0, y1] : [x0, x1]
    const reach = Math.max(5, Math.floor(long * 0.65))
    const tolerance = Math.max(2, Math.round(short * 0.55))
    /** Whether a line leads away from the wall on one side, at this place along it */
    const hasLeaf = (along: number, side: -1 | 1) => {
      let count = 0
      for (let step = short + 2; step < short + 2 + reach; step++) {
        const across = faces[side < 0 ? 0 : 1] + side * step
        const x = horizontal ? along : across, y = horizontal ? across : along
        if (x >= 0 && x < width && y >= 0 && y < height && dark[y * width + x]) count++
      }
      return count >= reach * 0.7
    }
    let isDoor = false
    for (const end of ends) {
      for (let along = end - tolerance; along <= end + tolerance && !isDoor; along++) isDoor = hasLeaf(along, -1) || hasLeaf(along, 1)
    }
    let doorCells = 0
    for (const index of cells) doorCells += doorways[index]
    if (doorCells > cells.length * 0.1) isDoor = true
    if (!isDoor && long < short * 5) continue
    for (const index of cells) {
      windows[index] = isDoor ? 0 : 1
      doorways[index] = isDoor ? 1 : 0
      structural[index] = 0
      walls[index] = 1
    }
  }
}

/** Removes small walls that are connected to nothing. Only for plan types where walls are always connected. */
export function removeObjects({ width, height, metersPerPixel }: Scan, { walls, structural, windows, doorways, repairs }: ScannedWalls): void {
  const seen = new Uint8Array(walls.length)
  const flood = floodFill(width, height)
  const take = (index: number) => {
    if (!walls[index] || seen[index]) return false
    seen[index] = 1
    return true
  }
  for (let start = 0; start < walls.length; start++) {
    const area = flood(start, take)
    if (!area) continue
    if (Math.max(area.x1 - area.x0 + 1, area.y1 - area.y0 + 1) * metersPerPixel > MAX_OBJECT) continue
    for (const index of area.cells) walls[index] = structural[index] = windows[index] = doorways[index] = repairs[index] = 0
  }
}
