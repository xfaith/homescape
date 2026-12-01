import { floodFill } from './floorPlanFlood'
import type { Run } from './floorPlanRegions'

/*
 * Detected rooms on a grid of cells. The grid decides which rooms touch where, and makes their shapes simple enough to
 * build. Its lines then go to the exact places of the walls (floorPlanLines.ts). Pure: no browser functions.
 */

/** Size of a cell (m); larger only when there would be too many */
const CELL = 0.1
/** Cells per side: enough for 10 cm cells in an image of the largest allowed width */
const MAX_CELLS = 1000
/** Widest gap between two rooms that can be a wall (m), and the share of it that the mask must cover */
const MAX_WALL = 0.65
const WALL_COVERED = 0.6
/** Grid lines that rooms share: how much wall they need (m; twice as much counts between two rooms) and how far apart they are (m) */
const LINES = { wall: 0.45, apart: 0.35 }
/** The same for a simpler shape */
const FEWER_LINES = { wall: 0.85, apart: 0.55 }
/** Widest and deepest recess or wall stub that is removed (m) */
const MAX_RECESS = { width: 0.55, depth: 0.45 }
/** A room's area changes at most by this share when its shape is simplified */
const MAX_CHANGE = 0.08

export interface RoomGrid {
  nx: number
  nz: number
  /** Size of a cell (m) */
  dx: number
  dz: number
  /** Room number from 1, 0 for none */
  cells: Int32Array
}

/** Addresses cells by their place along (`p`) and across (`q`) one direction */
function direction({ nx, nz, dx, dz }: RoomGrid, horizontal: boolean) {
  return {
    length: horizontal ? nx : nz,
    count: horizontal ? nz : nx,
    step: horizontal ? dx : dz,
    cross: horizontal ? dz : dx,
    at: (p: number, q: number) => (horizontal ? q * nx + p : p * nx + q),
  }
}

/** Puts the regions of the rooms on a grid. A cell belongs to the room at its center. */
function labelCells(regions: Run[][], width: number, depth: number): RoomGrid {
  const nx = Math.min(MAX_CELLS, Math.max(1, Math.ceil(width / CELL)))
  const nz = Math.min(MAX_CELLS, Math.max(1, Math.ceil(depth / CELL)))
  const cells = new Int32Array(nx * nz)
  // Regions are in a 1000 x 1000 space
  const from = (n: number, size: number) => Math.max(0, Math.ceil(n / 1000 * size - 0.5))
  const to = (n: number, size: number) => Math.min(size, Math.ceil(n / 1000 * size - 0.5))
  regions.forEach((runs, i) => {
    for (const [x, y, w, h] of runs) {
      const x0 = from(x, nx), x1 = to(x + w, nx)
      for (let z = from(y, nz); z < to(y + h, nz); z++) for (let column = x0; column < x1; column++) cells[z * nx + column] = i + 1
    }
  })
  return { nx, nz, dx: width / nx, dz: depth / nz, cells }
}

/** Splits narrow gaps between two rooms in the middle of their wall. Only where the mask has one: a courtyard stays open. */
function joinRooms(grid: RoomGrid, wallAt: (x: number, z: number) => boolean): void {
  const { cells } = grid
  const base = cells.slice()
  for (const horizontal of [true, false]) {
    const { length, count, step, at } = direction(grid, horizontal)
    for (let q = 0; q < count; q++) {
      for (let p = 0; p < length;) {
        if (!base[at(p, q)]) {
          p++
          continue
        }
        const left = base[at(p++, q)], start = p
        while (p < length && !base[at(p, q)]) p++
        if (p === length || p === start || left === base[at(p, q)] || (p - start) * step > MAX_WALL) continue
        let covered = 0
        for (let i = start; i < p; i++) if (horizontal ? wallAt(i, q) : wallAt(q, i)) covered++
        if (covered < (p - start) * WALL_COVERED) continue
        for (let i = start; i < p; i++) if (!cells[at(i, q)]) cells[at(i, q)] = i < (start + p) / 2 ? left : base[at(p, q)]
      }
    }
  }
}

/** Grid lines where rooms begin and end along much wall. The strongest ones replace the weaker ones near them. */
function sharedLines(grid: RoomGrid, horizontal: boolean, { wall, apart }: typeof LINES): number[] {
  const { cells } = grid
  const { length, count, step, cross, at } = direction(grid, horizontal)
  const votes = new Float64Array(length + 1)
  for (let p = 1; p < length; p++) {
    for (let q = 0; q < count; q++) {
      const before = cells[at(p - 1, q)], after = cells[at(p, q)]
      if (before !== after) votes[p] += cross * (before && after ? 2 : 1)
    }
  }
  const candidates = Array.from({ length: length - 1 }, (_, i) => i + 1).filter(p => votes[p] >= wall).sort((a, b) => votes[b] - votes[a])
  const tolerance = Math.max(1, Math.floor(apart / step))
  const picked = [0, length]
  for (const p of candidates) if (picked.every(other => Math.abs(p - other) > tolerance)) picked.push(p)
  return picked.sort((a, b) => a - b)
}

/**
 * Simplifies all rooms together, so they still fit: every field between the shared lines goes to the room that has most
 * of it. Small offsets and holes at junctions disappear, and narrow strips do not become walls of their own.
 */
function regularize(grid: RoomGrid, lines: typeof LINES): Int32Array {
  const { cells, nx } = grid
  const xs = sharedLines(grid, true, lines), zs = sharedLines(grid, false, lines)
  const result = new Int32Array(cells.length)
  for (let j = 0; j < zs.length - 1; j++) {
    for (let i = 0; i < xs.length - 1; i++) {
      const counts = new Map<number, number>()
      for (let z = zs[j]; z < zs[j + 1]; z++) {
        for (let x = xs[i]; x < xs[i + 1]; x++) {
          const id = cells[z * nx + x]
          counts.set(id, (counts.get(id) ?? 0) + 1)
        }
      }
      const winner = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0
      if (winner) for (let z = zs[j]; z < zs[j + 1]; z++) result.fill(winner, z * nx + xs[i], z * nx + xs[i + 1])
    }
  }
  return result
}

/**
 * Without shallow recesses and wall stubs, which are often furniture or fixtures. They need a straight edge behind them,
 * so long narrow halls stay. Cells only change between a room and the outside, never between two rooms.
 */
function withoutRecesses(grid: RoomGrid): Int32Array {
  const { cells } = grid
  const result = cells.slice()
  for (const horizontal of [true, false]) {
    const { length, count, step, cross, at } = direction(grid, horizontal)
    for (let q = 1; q < count - 1; q++) {
      for (let p = 1; p < length - 1;) {
        const id = cells[at(p, q)], start = p++
        while (p < length && cells[at(p, q)] === id) p++
        const end = p, other = cells[at(start - 1, q)]
        if (end === length || cells[at(end, q)] !== other || id === other || (id && other) || (end - start) * step > MAX_RECESS.width) continue
        const allAre = (row: number, value: number) => {
          for (let i = start; i < end; i++) if (cells[at(i, row)] !== value) return false
          return true
        }
        const closed = [-1, 1].some(side => {
          let depth = 0, row = q
          while (depth * cross <= MAX_RECESS.depth && row >= 0 && row < count && allAre(row, id)) {
            depth++
            row += side
          }
          return depth * cross <= MAX_RECESS.depth && row >= 0 && row < count && allAre(row, other)
        })
        if (closed) for (let i = start; i < end; i++) if (result[at(i, q)] === id) result[at(i, q)] = other
      }
    }
  }
  return result
}

/** Takes the simplest shape in which every room keeps its pieces and nearly its area */
function simplify(grid: RoomGrid, rooms: number): void {
  const { cells, nx, nz } = grid
  const flood = floodFill(nx, nz)
  const measure = (values: Int32Array) => {
    const area = new Int32Array(rooms + 1), pieces = new Int32Array(rooms + 1), seen = new Uint8Array(values.length)
    for (let i = 0; i < values.length; i++) {
      const id = values[i]
      area[id]++
      const piece = id ? flood(i, next => {
        if (seen[next] || values[next] !== id) return false
        seen[next] = 1
        return true
      }) : null
      if (piece) pieces[id]++
    }
    return { area, pieces }
  }
  /** Length of all edges, in cells */
  const edgesOf = (values: Int32Array) => {
    let edges = 0
    for (let z = 0; z < nz; z++) {
      for (let x = 0; x < nx; x++) {
        const i = z * nx + x
        if (x && values[i] !== values[i - 1]) edges++
        if (z && values[i] !== values[i - nx]) edges++
      }
    }
    return edges
  }
  const before = measure(cells)
  let best = edgesOf(cells)
  for (const candidate of [withoutRecesses(grid), regularize(grid, FEWER_LINES)]) {
    const after = measure(candidate), edges = edgesOf(candidate)
    const sound = (id: number) => after.area[id] > 0 && after.pieces[id] === before.pieces[id] && Math.abs(after.area[id] - before.area[id]) <= before.area[id] * MAX_CHANGE
    if (edges >= best || !Array.from({ length: rooms }, (_, i) => i + 1).every(sound)) continue
    best = edges
    cells.set(candidate)
  }
}

/** `depth` and `width` are the size of the image (m), and `wallAt` tells whether the mask has a barrier at a cell of a grid with this size */
export function buildRoomGrid(regions: Run[][], width: number, depth: number, wallAt: (x: number, z: number, nx: number, nz: number) => boolean, clean: boolean): RoomGrid {
  const grid = labelCells(regions, width, depth)
  joinRooms(grid, (x, z) => wallAt(x, z, grid.nx, grid.nz))
  const regular = regularize(grid, LINES)
  // Never lose a room: without the simpler shapes when a very narrow one would disappear
  const left = new Set(regular)
  if (regions.every((_, i) => left.has(i + 1))) grid.cells.set(regular)
  if (clean) simplify(grid, regions.length)
  return grid
}
