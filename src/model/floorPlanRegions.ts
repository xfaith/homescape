import { positive } from './floorPlanCoordinates'
import { mergeDetectedRooms, spaceOf, type DetectedRoom } from './floorPlanDetection'
import { depthAt, project, type Projection } from './floorPlanProjection'

/*
 * Detected regions as cells. A region is stored as an SVG path of rectangles in a 1000 x 1000 space ("M x y h w v h h -w Z"
 * per run); comparing two detections or moving a region to a cropped or turned image is done on a grid.
 */

export type Run = [x: number, y: number, w: number, h: number]

const PATH = 1000
/** Cells per side when two detections are compared */
const MATCH_GRID = 500
/** Below this share of common area (intersection over union) a carried name or type is only a guess */
const CLEAR_MATCH = 0.5
/** A region that shares less than this with every earlier piece is new */
const MIN_SHARE = 0.25

export function regionRuns(path: string): Run[] {
  const runs: Run[] = []
  for (const m of path.matchAll(/M([\d.eE+-]+)\s+([\d.eE+-]+)h([\d.eE+-]+)v([\d.eE+-]+)h[\d.eE+-]+Z/g)) runs.push([Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])])
  return runs
}

const runsToPath = (runs: Run[]) => runs.map(([x, y, w, h]) => `M${x} ${y}h${w}v${h}h${-w}Z`).join(' ')

/** The separately detected regions of a room: several after merging, else one */
export function roomPieces(room: DetectedRoom): Run[][] {
  const runs = regionRuns(room.regionPath)
  if (!room.pieceRuns || room.pieceRuns.length < 2 || room.pieceRuns.reduce((a, b) => a + b, 0) !== runs.length) return [runs]
  let at = 0
  return room.pieceRuns.map(count => runs.slice(at, (at += count)))
}

/** Calls back with every grid cell whose center lies in one of the runs */
function eachCell(runs: Run[], grid: number, visit: (index: number) => void) {
  const k = grid / PATH
  for (const [x, y, w, h] of runs) {
    const x0 = Math.max(0, Math.ceil(x * k - 0.5)), x1 = Math.min(grid, Math.ceil((x + w) * k - 0.5))
    const y0 = Math.max(0, Math.ceil(y * k - 0.5)), y1 = Math.min(grid, Math.ceil((y + h) * k - 0.5))
    for (let cy = y0; cy < y1; cy++) for (let cx = x0; cx < x1; cx++) visit(cy * grid + cx)
  }
}

/** Whether the user changed anything about a room that a new detection has to keep */
const edited = (room: DetectedRoom) => Boolean(room.name || room.typeSet || room.areaId !== undefined || (room.pieceRuns && room.pieceRuns.length > 1))

export interface CarriedRooms {
  rooms: DetectedRoom[]
  excluded: DetectedRoom[]
  /** Names that no region of the new detection could take */
  lost: string[]
}

/**
 * Brings room names, types, merges and exclusions over to a new detection, by common area. Merges are kept per detected
 * piece, so a wall drawn through a merged room still splits it. A carried edit whose region changed a lot is marked
 * `unclear` for the user to check instead of being trusted or dropped.
 */
export function carryRoomEdits(previous: DetectedRoom[], excluded: DetectedRoom[], next: DetectedRoom[]): CarriedRooms {
  const pieces: { owner: number; area: number }[] = [] // owner: index in previous, -1 for an excluded region
  const labels = new Int32Array(MATCH_GRID * MATCH_GRID)
  const addPiece = (runs: Run[], owner: number) => {
    const piece = { owner, area: 0 }
    pieces.push(piece)
    eachCell(runs, MATCH_GRID, index => {
      labels[index] = pieces.length
      piece.area++
    })
  }
  excluded.forEach(room => addPiece(regionRuns(room.regionPath), -1))
  previous.forEach((room, owner) => roomPieces(room).forEach(runs => addPiece(runs, owner)))

  // How much of every new region lies in every earlier piece
  const found = next.map(room => {
    const shared = new Map<number, number>()
    let area = 0
    eachCell(regionRuns(room.regionPath), MATCH_GRID, index => {
      area++
      const piece = labels[index] - 1
      if (piece >= 0) shared.set(piece, (shared.get(piece) ?? 0) + 1)
    })
    let best = -1
    for (const [piece, cells] of shared) if (best < 0 || cells > shared.get(best)!) best = piece
    if (best >= 0 && shared.get(best)! < area * MIN_SHARE) best = -1
    return { room, area, shared, best }
  })

  const stillExcluded: DetectedRoom[] = []
  const claimed = new Map<number, typeof found>() // piece -> the new regions that match it best
  for (const entry of found) {
    const entries = claimed.get(entry.best)
    if (entries) entries.push(entry)
    else claimed.set(entry.best, [entry])
  }
  const areas = new Map<number, number>() // owner -> area of its pieces
  for (const piece of pieces) areas.set(piece.owner, (areas.get(piece.owner) ?? 0) + piece.area)
  const members = new Map<number, typeof found>() // owner -> its new regions
  const fresh: { entry: (typeof found)[number]; from: DetectedRoom | null }[] = []
  pieces.forEach((piece, index) => {
    const claims = (claimed.get(index) ?? []).sort((a, b) => b.shared.get(index)! - a.shared.get(index)!)
    if (piece.owner < 0) {
      for (const entry of claims) {
        if (entry.shared.get(index)! >= entry.area * 0.5) stillExcluded.push(entry.room)
        else fresh.push({ entry, from: null })
      }
      return
    }
    // The largest part of a piece keeps its place; the others were split off and become rooms of their own
    claims.forEach((entry, i) => {
      if (i) fresh.push({ entry, from: previous[piece.owner] })
      else {
        const entries = members.get(piece.owner)
        if (entries) entries.push(entry)
        else members.set(piece.owner, [entry])
      }
    })
  })
  for (const entry of found) if (entry.best < 0) fresh.push({ entry, from: null })

  const lost: string[] = []
  const rooms: DetectedRoom[] = []
  previous.forEach((before, owner) => {
    const parts = members.get(owner)
    if (!parts?.length) {
      if (before.name) lost.push(before.name)
      return
    }
    const beforeArea = areas.get(owner) ?? 0
    let common = 0
    let swallowed = false
    for (const part of parts) {
      for (const [index, cells] of part.shared) {
        const piece = pieces[index]
        if (piece.owner === owner) common += cells
        // The wall to another room the user had edited is gone: which name is right?
        else if (piece.owner >= 0 && cells > piece.area * 0.5 && edited(previous[piece.owner])) swallowed = true
      }
    }
    const afterArea = parts.reduce((sum, part) => sum + part.area, 0)
    const merged = parts.map(part => part.room).reduce(mergeDetectedRooms)
    const guess = edited(before) && common < (beforeArea + afterArea - common) * CLEAR_MATCH
    rooms.push({
      ...merged,
      id: before.id,
      name: before.name,
      areaId: before.areaId,
      ...(before.typeSet ? { spaceType: before.spaceType, typeSet: true } : {}),
      unclear: before.unclear || guess || swallowed || undefined,
    })
  })
  // Ids stay unique and stable, so "Room 3" keeps its number
  let id = Math.max(0, ...previous.map(room => room.id))
  for (const { entry, from } of fresh) {
    // A part split off has no name that could say what it is
    const typed = from && (from.typeSet || (!from.spaceType && spaceOf(from) !== 'indoor'))
    rooms.push({ ...entry.room, id: ++id, ...(typed ? { spaceType: spaceOf(from), typeSet: true } : {}) })
  }
  return { rooms: rooms.sort((a, b) => b.area - a.area), excluded: stillExcluded, lost }
}

/**
 * Regions after the image was cropped, turned or straightened. `toOld` maps new normalized image coordinates to the old ones. Regions
 * outside the new image disappear; merged pieces stay apart so the next detection can still match them.
 */
export function remapRooms(rooms: DetectedRoom[], toOld: Projection, scale: { width: number; aspect: number }): DetectedRoom[] {
  const labels = new Int32Array(PATH * PATH)
  const owners: { room: number; runs: Run[] }[] = []
  rooms.forEach((room, index) => roomPieces(room).forEach(runs => {
    owners.push({ room: index, runs: [] })
    eachCell(runs, PATH, cell => { labels[cell] = owners.length })
  }))
  for (let y = 0; y < PATH; y++) {
    let start = 0, current = 0
    for (let x = 0; x <= PATH; x++) {
      let label = 0
      if (x < PATH) {
        const at = { x: (x + 0.5) / PATH, y: (y + 0.5) / PATH }
        // Behind the horizon of a photo there is nothing to take over
        const p = depthAt(toOld, at) > 1e-6 ? project(toOld, at) : { x: -1, y: -1 }
        const cx = Math.floor(p.x * PATH), cy = Math.floor(p.y * PATH)
        if (cx >= 0 && cy >= 0 && cx < PATH && cy < PATH) label = labels[cy * PATH + cx]
      }
      if (label === current) continue
      if (current) owners[current - 1].runs.push([start, y, x - start, 1])
      start = x
      current = label
    }
  }
  return rooms.flatMap((room, index) => {
    const pieces = owners.filter(owner => owner.room === index && owner.runs.length).map(owner => owner.runs)
    const runs = pieces.flat()
    const cells = runs.reduce((sum, run) => sum + run[2], 0)
    if (cells < 20) return []
    // A loop, not Math.min(...runs): a hatched plan can have more runs than a call can take arguments
    let x0 = PATH, y0 = PATH, x1 = 0, y1 = 0
    for (const [x, y, w] of runs) {
      x0 = Math.min(x0, x)
      x1 = Math.max(x1, x + w)
      y0 = Math.min(y0, y)
      y1 = Math.max(y1, y + 1)
    }
    // The label goes to the cell nearest to the middle, so it stays inside L shapes
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2
    let label = { x: cx, y: cy }, nearest = Infinity
    for (const [x, y, w] of runs) {
      const lx = Math.max(x + 0.5, Math.min(x + w - 0.5, cx))
      const distance = Math.hypot(lx - cx, y + 0.5 - cy)
      if (distance < nearest) {
        nearest = distance
        label = { x: lx, y: y + 0.5 }
      }
    }
    const depth = scale.width / positive(scale.aspect)
    return [{
      ...room,
      x: x0 / PATH, y: y0 / PATH, width: (x1 - x0) / PATH, height: (y1 - y0) / PATH,
      widthM: (x1 - x0) / PATH * scale.width, depthM: (y1 - y0) / PATH * depth,
      area: cells / (PATH * PATH) * scale.width * depth,
      confidence: cells / ((x1 - x0) * (y1 - y0)),
      regionPath: runsToPath(runs),
      pieceRuns: pieces.length > 1 ? pieces.map(piece => piece.length) : undefined,
      labelX: label.x / PATH, labelY: label.y / PATH,
    }]
  })
}
