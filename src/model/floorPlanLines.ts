import { WALL_IN } from './geometry'
import type { Run } from './floorPlanRegions'

/*
 * Exact positions for the wall lines of an imported plan. The import decides on a coarse grid which rooms touch where;
 * here every grid line that carries walls moves to where those walls really are in the detection. Walls that touch stay
 * on one line, so no small steps appear; walls apart from each other may get lines of their own. Lines never pass each
 * other, so rooms still share their walls and cannot overlap.
 */

/** Farthest a wall may be from its grid line (m): walls this close were put on one line by the import */
const REACH = 0.6
/** Thickest wall between two rooms (m) */
const MAX_WALL = 0.65
/** Lines keep at least this share of their distance */
const MIN_SPACING = 0.5
/** And this much (m), unless they were closer before: wallRuns looks 5 cm beyond a wall for the room behind it */
const MIN_DISTANCE = 0.1
/** Walls that differ by less than this stay in line, although they do not touch (m) */
const ALIGNED = 0.08

export interface Partition {
  /** Room number (from 1) of every cell, 0 outside the rooms */
  cells: Int32Array
  nx: number
  nz: number
  /** Positions of the grid lines in metres from the left and top edge of the image */
  xs: Float64Array
  zs: Float64Array
}

export interface DetectedEdges {
  /** Detected regions in room order, in the 1000 x 1000 space of region paths */
  regions: Run[][]
  /** Rooms that end without a wall where nothing is next to them */
  open: boolean[]
  width: number
  height: number
  /** Whether a pixel belongs to a wall, door or window */
  barrier: (index: number) => boolean
}

function labelPixels({ regions, width, height }: DetectedEdges) {
  const labels = new Int32Array(width * height)
  regions.forEach((runs, room) => {
    for (const [x, y, w, h] of runs) {
      const x0 = Math.max(0, Math.round((x * width) / 1000)), x1 = Math.min(width, Math.round(((x + w) * width) / 1000))
      const y0 = Math.max(0, Math.round((y * height) / 1000)), y1 = Math.min(height, Math.round(((y + h) * height) / 1000))
      for (let row = y0; row < y1; row++) labels.fill(room + 1, row * width + x0, row * width + x1)
    }
  })
  return labels
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

/** Walls of one grid line that touch each other: cell rows [from, to) and where the detection has them */
interface Stretch { from: number; to: number; targets: number[] }
/** Stretches that share a position */
interface Group { at: number; stretches: Stretch[] }

/** One direction of the plan: `lines` run across it, `rows` along it */
interface Direction {
  cells: Int32Array
  lines: Float64Array
  rows: Float64Array
  pixels: number
  pixelRows: number
  length: number
  rowLength: number
  /** The pixel at a position along the direction, in a pixel row */
  index: (at: number, row: number) => number
}

const rowCountOf = (stretches: Stretch[]) => stretches.reduce((sum, { from, to }) => sum + to - from, 0)

/** Moves the lines of one direction; lines are added where walls apart from each other need different places */
function moveLines(direction: Direction, labels: Int32Array, { barrier, open }: DetectedEdges): { cells: Int32Array; lines: Float64Array } {
  const { cells, lines: base, rows, pixels, pixelRows, length, rowLength, index } = direction
  const columns = base.length - 1, rowCount = rows.length - 1
  const pixel = length / pixels
  const reach = Math.max(1, Math.round(REACH / pixel))
  const pixelRow = Array.from({ length: rowCount }, (_, q) => Math.max(0, Math.min(pixelRows - 1, Math.floor(((rows[q] + rows[q + 1]) / 2 / rowLength) * pixelRows))))

  /** The pixel edge nearest to `near` where `room` ends (side 1) or begins (-1); null when it is too far away */
  const edgeOf = (room: number, near: number, row: number, side: 1 | -1): number | null => {
    const label = (at: number) => (at >= 0 && at < pixels ? labels[index(at, row)] : 0)
    for (let offset = 0; offset <= reach; offset++) {
      for (const edge of offset ? [near - offset, near + offset] : [near]) {
        if (label(side === 1 ? edge - 1 : edge) === room && label(side === 1 ? edge : edge - 1) !== room) return edge
      }
    }
    return null
  }

  const target = (before: number, after: number, near: number, row: number): number | null => {
    const end = before ? edgeOf(before, near, row, 1) : null
    const start = after ? edgeOf(after, near, row, -1) : null
    // Between two rooms: the middle of their wall
    if (before && after) return end !== null && start !== null && start >= end && (start - end) * pixel <= MAX_WALL ? ((end + start) / 2) * pixel : null
    // Walls are drawn around the boundary: half of one lies between it and the room's inner face
    if (end !== null) return end * pixel + (!open[before - 1] && end < pixels && barrier(index(end, row)) ? WALL_IN : 0)
    if (start !== null) return start * pixel - (!open[after - 1] && start > 0 && barrier(index(start - 1, row)) ? WALL_IN : 0)
    return null
  }

  const stretchesOf = (line: number) => {
    const stretches: Stretch[] = []
    const near = Math.round((base[line] / length) * pixels)
    for (let q = 0; q < rowCount; q++) {
      const before = line ? cells[q * columns + line - 1] : 0, after = line < columns ? cells[q * columns + line] : 0
      if (before === after) continue
      let stretch = stretches.at(-1)
      if (stretch?.to === q) stretch.to++
      else stretches.push(stretch = { from: q, to: q + 1, targets: [] })
      const at = target(before, after, near, pixelRow[q])
      if (at !== null) stretch.targets.push(at)
    }
    return stretches
  }
  // A few stray rows do not say where a long wall is
  const reliable = ({ from, to, targets }: Stretch) => targets.length > 0 && targets.length * 3 >= to - from

  /** All walls of a line in one place: where most of them are, or on the grid */
  const together = (line: number, stretches: Stretch[], moved: boolean): Group[] => {
    const targets = moved ? stretches.filter(reliable).flatMap(stretch => stretch.targets) : []
    return [{ at: targets.length ? median(targets) : base[line], stretches }]
  }
  const apart = (line: number, stretches: Stretch[]): Group[] => {
    const known = stretches.filter(reliable).map(stretch => ({ stretch, at: median(stretch.targets) })).sort((a, b) => a.at - b.at)
    if (!known.length) return together(line, stretches, false)
    const found: (typeof known)[] = []
    for (const entry of known) {
      const last = found.at(-1)
      if (last && entry.at - last[0].at <= ALIGNED) last.push(entry)
      else found.push([entry])
    }
    const groups: Group[] = found.map(entries => ({ at: median(entries.flatMap(entry => entry.stretch.targets)), stretches: entries.map(entry => entry.stretch) }))
    // A stretch without a place of its own follows the longest walls of its line
    const largest = groups.reduce((a, b) => (rowCountOf(b.stretches) > rowCountOf(a.stretches) ? b : a))
    largest.stretches.push(...stretches.filter(stretch => !reliable(stretch)))
    return groups
  }

  const used: { line: number; votes: number; step: number; stretches: Stretch[]; groups: Group[] }[] = []
  for (let line = 0; line <= columns; line++) {
    const stretches = stretchesOf(line)
    if (stretches.length) used.push({ line, votes: rowCountOf(stretches), step: 0, stretches, groups: apart(line, stretches) })
  }
  // Lines that would come too close share one place again, then go back to the grid, the one with less wall first. On
  // the grid none are too close, so this ends.
  for (let changed = true; changed;) {
    changed = false
    for (let i = 1; i < used.length; i++) {
      const a = used[i - 1], b = used[i]
      const distance = base[b.line] - base[a.line]
      if (b.groups[0].at - a.groups.at(-1)!.at >= Math.max(distance * MIN_SPACING, Math.min(distance, MIN_DISTANCE)) - 1e-9) continue
      const [weak, strong] = a.votes < b.votes ? [a, b] : [b, a]
      const back = weak.step < 2 ? weak : strong
      back.step++
      back.groups = together(back.line, back.stretches, back.step === 1)
      changed = true
    }
  }

  const byLine = new Map(used.map(entry => [entry.line, entry.groups]))
  const lines: number[] = []
  const walls: boolean[] = []
  /** Every new column: the old one right of it, and the walls further right when it lies between the groups of a line */
  const sources: { column: number; right: Stretch[] }[] = []
  for (let line = 0; line <= columns; line++) {
    const groups = byLine.get(line)
    for (const [i, group] of (groups ?? [null]).entries()) {
      if (i) sources.push({ column: line, right: groups!.slice(i).flatMap(entry => entry.stretches) })
      lines.push(group ? group.at : base[line])
      walls.push(Boolean(group))
    }
    if (line < columns) sources.push({ column: line, right: [] })
  }
  const next = new Int32Array(sources.length * rowCount)
  sources.forEach(({ column, right }, at) => {
    for (let q = 0; q < rowCount; q++) next[q * sources.length + at] = column < columns ? cells[q * columns + column] : 0
    // Where the wall is further right, this still belongs to the room left of it
    for (const { from, to } of right) for (let q = from; q < to; q++) next[q * sources.length + at] = column ? cells[q * columns + column - 1] : 0
  })
  return { cells: next, lines: inOrder(lines, walls) }
}

/** Spreads the lines without walls between their neighbors: they mean nothing, but have to stay in order */
function inOrder(lines: number[], walls: boolean[]): Float64Array {
  const result = Float64Array.from(lines)
  const first = walls.indexOf(true), final = walls.lastIndexOf(true)
  if (first < 0) return result
  for (let line = first - 1; line >= 0; line--) result[line] = Math.min(result[line], result[line + 1])
  for (let line = final + 1; line < result.length; line++) result[line] = Math.max(result[line], result[line - 1])
  for (let line = first + 1, last = first; line <= final; line++) {
    if (!walls[line]) continue
    for (let between = last + 1; between < line; between++) result[between] = result[last] + ((result[line] - result[last]) * (between - last)) / (line - last)
    last = line
  }
  return result
}

function transposed(cells: Int32Array, columns: number): Int32Array {
  const rows = cells.length / columns
  const result = new Int32Array(cells.length)
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) result[column * rows + row] = cells[row * columns + column]
  return result
}

/** The same rooms with their walls at their exact places; the result can have more lines than the grid */
export function exactPartition({ cells, xs, zs }: Partition, detected: DetectedEdges): Partition {
  const { width, height } = detected
  const labels = labelPixels(detected)
  const widthM = xs[xs.length - 1], depthM = zs[zs.length - 1]
  const across = moveLines({
    cells, lines: xs, rows: zs, pixels: width, pixelRows: height, length: widthM, rowLength: depthM,
    index: (at, row) => row * width + at,
  }, labels, detected)
  const nx = across.lines.length - 1
  const down = moveLines({
    cells: transposed(across.cells, nx), lines: zs, rows: across.lines, pixels: height, pixelRows: width, length: depthM, rowLength: widthM,
    index: (at, row) => at * width + row,
  }, labels, detected)
  const nz = down.lines.length - 1
  return { cells: transposed(down.cells, nz), nx, nz, xs: across.lines, zs: down.lines }
}
