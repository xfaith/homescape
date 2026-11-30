import { positive, type Point2 } from './floorPlanCoordinates'
import { roomProblem, type BoundaryEdit, type DetectedRoom, type RoomProblem } from './floorPlanDetection'
import { regionRuns } from './floorPlanRegions'

/*
 * Why a place on the plan is no room. Works on the mask of the last detection, whose colored pixels are exactly the
 * barriers the detector used, so nothing has to be detected again. Pure: no browser functions.
 */

/** Colors of the detection mask, RGBA */
export interface GapMask {
  data: Uint8ClampedArray
  width: number
  height: number
}

/** A place where an area is open, from wall to wall in normalized image coordinates */
export interface PlanGap {
  from: Point2
  to: Point2
  widthM: number
}

export type AreaAnswer =
  | { kind: 'room'; room: number }
  /** The user left this region out (index in the list of excluded regions) */
  | { kind: 'excluded'; index: number }
  /** A wall, an opening or something taken for one */
  | { kind: 'wall' }
  /** Closed, but no room */
  | { kind: 'closed'; problem: RoomProblem; area: number; path: string }
  /** Closed and large enough, but not in the list: the result is out of date */
  | { kind: 'outdated' }
  /** Closing all these gaps makes it a room */
  | { kind: 'open'; gaps: PlanGap[]; area: number; path: string }
  /** Not surrounded by walls, or open in too many places */
  | { kind: 'outside' }

/** More or wider gaps (m) than this mean that walls are missing */
const MAX_GAPS = 6
const MAX_GAP = 4
/** Gaps may take this share of an area's outline */
const MAX_OPEN_SHARE = 0.4
/** How many nooks (behind furniture, for example) the search may leave for the larger area around them */
const MAX_NOOKS = 12
/** Steps of the distance to the nearest barrier per pixel, when ways out are compared */
const LEVELS = 4

/** A grid one cell larger on every side than the mask. The extra ring is the outside. */
interface Grid {
  width: number
  height: number
  barrier: Uint8Array
}

interface Seal {
  cells: number[]
  from: number
  to: number
  length: number
}

const onRing = ({ width, height }: Grid, index: number) => {
  const x = index % width
  return x === 0 || x === width - 1 || index < width || index >= width * (height - 1)
}

/** Distance of every cell to the nearest barrier in cells, zero in barriers (exact, linear time: Meijster's algorithm) */
function clearance({ width, height, barrier }: Grid): Float32Array {
  const far = width + height
  const column = new Int32Array(width * height)
  for (let x = 0; x < width; x++) {
    let d = far
    for (let i = x; i < width * height; i += width) column[i] = d = barrier[i] ? 0 : Math.min(far, d + 1)
    d = far
    for (let i = width * (height - 1) + x; i >= 0; i -= width) {
      d = Math.min(column[i], d + 1)
      column[i] = d
    }
  }
  const result = new Float32Array(width * height)
  const site = new Int32Array(width), start = new Int32Array(width)
  for (let y = 0; y < height; y++) {
    const row = y * width
    const at = (x: number, s: number) => (x - s) ** 2 + column[row + s] ** 2
    let top = 0
    site[0] = start[0] = 0
    for (let x = 1; x < width; x++) {
      while (top >= 0 && at(start[top], site[top]) > at(start[top], x)) top--
      if (top < 0) {
        top = 0
        site[0] = x
        start[0] = 0
      } else {
        const s = site[top]
        const from = 1 + Math.floor((x * x - s * s + column[row + x] ** 2 - column[row + s] ** 2) / (2 * (x - s)))
        if (from < width) {
          top++
          site[top] = x
          start[top] = from
        }
      }
    }
    for (let x = width - 1; x >= 0; x--) {
      result[row + x] = Math.sqrt(at(x, site[top]))
      if (x === start[top]) top--
    }
  }
  return result
}

/** From a cell to the middle of the space around it, where the distance to the barriers is largest */
function climb({ width, height, barrier }: Grid, clear: Float32Array, start: number): number {
  let best = start
  for (;;) {
    const x = best % width, y = (best - x) / width
    let next = best
    for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
      for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
        const index = ny * width + nx
        // Not diagonally between two barriers
        if (barrier[index] || (barrier[y * width + nx] && barrier[ny * width + x])) continue
        if (clear[index] > clear[next]) next = index
      }
    }
    if (next === best) return best
    best = next
  }
}

/** The way out that stays as far from barriers as possible, from `start` to the ring; null when there is none */
function widestWayOut(grid: Grid, clear: Float32Array, start: number): number[] | null {
  const { width, height, barrier } = grid
  const total = width * height
  const level = (index: number) => Math.round(clear[index] * LEVELS)
  const parent = new Int32Array(total).fill(-1)
  const buckets: number[][] = []
  const heads: number[] = []
  let current = level(start)
  buckets[current] = [start]
  parent[start] = start
  for (; current >= 0; current--) {
    const bucket = buckets[current]
    if (!bucket) continue
    for (let head = heads[current] ?? 0; head < bucket.length; head++) {
      const index = bucket[head]
      if (onRing(grid, index)) {
        const way = [index]
        for (let at = index; at !== start;) way.push(at = parent[at])
        return way.reverse()
      }
      const x = index % width
      for (const next of [x > 0 ? index - 1 : -1, x < width - 1 ? index + 1 : -1, index - width, index + width]) {
        if (next < 0 || next >= total || barrier[next] || parent[next] >= 0) continue
        parent[next] = index
        const to = Math.min(current, level(next))
        ;(buckets[to] ??= []).push(next)
      }
    }
  }
  return null
}

/** Cells of a line without diagonal holes that a four-way search could pass */
function lineCells(width: number, from: number, to: number): number[] {
  let x = from % width, y = (from - x) / width
  const toX = to % width, toY = (to - toX) / width
  const dx = Math.abs(toX - x), dy = -Math.abs(toY - y)
  const sx = x < toX ? 1 : -1, sy = y < toY ? 1 : -1
  let error = dx + dy
  const cells: number[] = []
  for (;;) {
    cells.push(y * width + x)
    if (x === toX && y === toY) return cells
    const twice = 2 * error
    if (twice >= dy) { error += dy; x += sx }
    if (twice <= dx) { error += dx; y += sy }
  }
}

/** The barriers on both sides of the narrowest place, and the line between them */
function sealAt({ width, height, barrier }: Grid, clear: Float32Array, center: number): Seal | null {
  const cx = center % width, cy = (center - cx) / width
  const reach = Math.ceil(clear[center] * 1.6) + 3
  const nearest = (accept: (dx: number, dy: number, distance: number) => boolean) => {
    let best = -1, bestDistance = Infinity
    for (let y = Math.max(0, cy - reach); y <= Math.min(height - 1, cy + reach); y++) {
      for (let x = Math.max(0, cx - reach); x <= Math.min(width - 1, cx + reach); x++) {
        if (!barrier[y * width + x]) continue
        const distance = Math.hypot(x - cx, y - cy)
        if (distance < bestDistance && accept(x - cx, y - cy, distance)) {
          best = y * width + x
          bestDistance = distance
        }
      }
    }
    return best
  }
  const from = nearest(() => true)
  if (from < 0) return null
  const fx = (from % width) - cx, fy = Math.floor(from / width) - cy
  const to = nearest((dx, dy, distance) => dx * fx + dy * fy < -0.5 * distance * Math.hypot(fx, fy))
  if (to < 0) return null
  const tx = (to % width) - cx, ty = Math.floor(to / width) - cy
  // Both ends are barriers already
  return { from, to, length: Math.max(1, Math.hypot(tx - fx, ty - fy) - 1), cells: lineCells(width, from, to).filter(index => !barrier[index]) }
}

interface Region {
  cells: Int32Array
  open: boolean
  width: number
  height: number
  /** Cells next to a barrier */
  outline: number
}

function regionAt(grid: Grid, start: number): Region {
  const { width, height, barrier } = grid
  const total = width * height
  const seen = new Uint8Array(total)
  const queue = new Int32Array(total)
  let tail = 1, outline = 0, open = false
  let x0 = width, x1 = 0, y0 = height, y1 = 0
  queue[0] = start
  seen[start] = 1
  for (let head = 0; head < tail; head++) {
    const index = queue[head]
    const x = index % width, y = (index - x) / width
    x0 = Math.min(x0, x); x1 = Math.max(x1, x)
    y0 = Math.min(y0, y); y1 = Math.max(y1, y)
    let edge = false
    for (const next of [x > 0 ? index - 1 : -1, x < width - 1 ? index + 1 : -1, index - width, index + width]) {
      if (next < 0 || next >= total) open = true
      else if (barrier[next]) edge = true
      else if (!seen[next]) {
        seen[next] = 1
        queue[tail++] = next
      }
    }
    if (edge) outline++
  }
  return { cells: queue.slice(0, tail), open, width: x1 - x0 + 1, height: y1 - y0 + 1, outline }
}

/** A region as rectangles in the 1000 x 1000 space of detected rooms; the ring is left out */
function regionPath({ width, height }: Grid, cells: Int32Array): string {
  const sx = 1000 / (width - 2), sy = 1000 / (height - 2)
  const sorted = cells.slice().sort()
  const parts: string[] = []
  for (let i = 0; i < sorted.length;) {
    const first = i
    while (i + 1 < sorted.length && sorted[i + 1] === sorted[i] + 1) i++
    const x = sorted[first] % width, y = (sorted[first] - x) / width
    const w = (sorted[i] - sorted[first] + 1) * sx
    parts.push(`M${(x - 1) * sx} ${(y - 1) * sy}h${w}v${sy}h${-w}Z`)
    i++
  }
  return parts.join(' ')
}

const contains = (path: string, point: Point2) => {
  const px = point.x * 1000, py = point.y * 1000
  return regionRuns(path).some(([x, y, w, h]) => px >= x && px < x + w && py >= y && py < y + h)
}

/** Why a point of the plan belongs to no room, and what would change that. `minRoomArea` is the one used for the detection. */
export function explainArea(mask: GapMask, widthM: number, point: Point2, rooms: readonly DetectedRoom[], excluded: readonly DetectedRoom[], minRoomArea: number): AreaAnswer {
  const cell = (n: number, size: number) => Math.max(0, Math.min(size - 1, Math.floor(n * size)))
  const px = cell(point.x, mask.width), py = cell(point.y, mask.height)
  // The middle of the pixel: a point between two rows of a region could miss both by rounding
  const middle = { x: (px + 0.5) / mask.width, y: (py + 0.5) / mask.height }
  const room = rooms.find(entry => contains(entry.regionPath, middle))
  if (room) return { kind: 'room', room: room.id }
  const index = excluded.findIndex(entry => contains(entry.regionPath, middle))
  if (index >= 0) return { kind: 'excluded', index }

  const grid: Grid = { width: mask.width + 2, height: mask.height + 2, barrier: new Uint8Array((mask.width + 2) * (mask.height + 2)) }
  const { width, barrier } = grid
  for (let y = 0; y < mask.height; y++) {
    for (let x = 0; x < mask.width; x++) if (mask.data[(y * mask.width + x) * 4 + 3]) barrier[(y + 1) * width + x + 1] = 1
  }
  const clicked = (py + 1) * width + px + 1
  if (barrier[clicked]) return { kind: 'wall' }

  const meters = positive(widthM) / positive(mask.width)
  const areaOf = (region: Region) => region.cells.length * meters * meters
  const problemOf = (region: Region) => roomProblem(areaOf(region), region.width * meters, region.height * meters, region.cells.length / (region.width * region.height), minRoomArea)
  const around = regionAt(grid, clicked)
  if (!around.open) {
    const problem = problemOf(around)
    return problem ? { kind: 'closed', problem, area: areaOf(around), path: regionPath(grid, around.cells) } : { kind: 'outdated' }
  }

  const seals: Seal[] = []
  const put = (seal: Seal, value: 0 | 1) => { for (const index of seal.cells) barrier[index] = value }
  /** Where the search continues when the space around `start` turns out to be a nook: past its widest exit */
  let beyond = -1
  let start = clicked
  let nooks = 0
  let region: Region = around
  let clear = clearance(grid)
  while (region.open) {
    if (seals.length >= MAX_GAPS) return { kind: 'outside' }
    const from = climb(grid, clear, start)
    const way = widestWayOut(grid, clear, from)
    if (!way) return { kind: 'outside' }
    const levels = way.map(index => Math.round(clear[index] * LEVELS))
    const narrowest = levels.reduce((a, b) => Math.min(a, b))
    // It only gets wider on the way out: nothing surrounds this place
    if (narrowest >= levels[0]) return { kind: 'outside' }
    // The middle of the first narrowest stretch, such as a gap through a thick wall
    const first = levels.indexOf(narrowest)
    let last = first
    while (last + 1 < levels.length && levels[last + 1] <= narrowest + 1) last++
    const seal = sealAt(grid, clear, way[Math.floor((first + last) / 2)])
    if (!seal || !seal.cells.length || seal.length * meters > MAX_GAP) return { kind: 'outside' }
    if (!seals.length) beyond = way[Math.min(way.length - 1, last + 2)]
    put(seal, 1)
    seals.push(seal)
    region = regionAt(grid, from)
    if (!region.open && problemOf(region)) {
      if (++nooks > MAX_NOOKS) return { kind: 'outside' }
      for (const entry of seals.splice(0)) put(entry, 0)
      start = beyond
      region = around
    } else start = from
    if (region.open) clear = clearance(grid)
  }

  // Gaps inside the area are no gaps of it
  for (const seal of [...seals]) {
    if (seals.length === 1) break
    put(seal, 0)
    const without = regionAt(grid, start)
    if (without.open) put(seal, 1)
    else seals.splice(seals.indexOf(seal), 1)
  }
  region = regionAt(grid, clicked)
  const open = seals.reduce((sum, seal) => sum + seal.length, 0)
  if (region.open || problemOf(region) || open > region.outline * MAX_OPEN_SHARE) return { kind: 'outside' }
  const normalized = (index: number): Point2 => {
    const x = index % width
    return { x: (x - 0.5) / mask.width, y: ((index - x) / width - 0.5) / mask.height }
  }
  return {
    kind: 'open',
    gaps: seals.map(seal => ({ from: normalized(seal.from), to: normalized(seal.to), widthM: seal.length * meters })),
    area: areaOf(region),
    path: regionPath(grid, region.cells),
  }
}

/**
 * A painted stroke that closes a gap. Strokes have round ends, so it starts a little inside the gap: otherwise it would
 * paint over the end of a door or window next to it. `aspect` is the mask's width to height ratio.
 */
export function closingEdit(gap: PlanGap, tool: BoundaryEdit['tool'], thicknessM: number, widthM: number, aspect: number): BoundaryEdit {
  const dx = (gap.to.x - gap.from.x) * widthM, dy = ((gap.to.y - gap.from.y) * widthM) / positive(aspect)
  const length = positive(Math.hypot(dx, dy))
  // Reaches 3 cm into both walls; a tenth of the gap stays a line, so the stroke keeps its direction
  const inset = Math.max(0, Math.min(0.45, (thicknessM / 2 - 0.03) / length))
  const at = (share: number): Point2 => ({ x: gap.from.x + (gap.to.x - gap.from.x) * share, y: gap.from.y + (gap.to.y - gap.from.y) * share })
  return { tool, from: at(inset), to: at(1 - inset), thicknessM }
}
