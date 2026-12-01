import { t } from '@/i18n'
import { imageToWorld } from './floorPlanCoordinates'
import { isOutdoorSpace, spaceOf, type DetectedRoom, type DetectedSpaceType } from './floorPlanDetection'
import { buildRoomGrid, type RoomGrid } from './floorPlanGrid'
import { exactPartition } from './floorPlanLines'
import { isOpeningCell, isVirtualCell } from './floorPlanMask'
import { placeOpenings, type OpeningDiagnostic, type OpeningOptions } from './floorPlanOpenings'
import { regionRuns, type Run } from './floorPlanRegions'
import { indoorFloor } from './generate'
import { wallRuns } from './geometry'
import { uid } from './ids'
import type { ReferencePlan } from './referencePlan'
import type { Item, Rect, Room } from './types'
import { UserError } from './userError'

export { countOpeningCandidates, fitDoorSwingCombination } from './floorPlanOpenings'
export type { OpeningCandidateCounts, OpeningDiagnostic, OpeningDiagnosticReason } from './floorPlanOpenings'

/*
 * Turns a detection result into rooms, doors and windows of the plan: the rooms on a grid (floorPlanGrid.ts), its lines at
 * the exact walls (floorPlanLines.ts), then the openings (floorPlanOpenings.ts).
 */

/** Something found on the plan that the user can add (floorPlanSuggestions.ts) */
export interface PlanSuggestion {
  item: Item
  /** Whether there is room for it */
  fits: boolean
}

export interface FloorPlanImport {
  rooms: Room[]
  items: Item[]
  skippedOpenings: number
  filteredOpenings?: number
  virtualBoundaries?: number
  unresolvedVirtualBoundary?: boolean
  openingDiagnostics?: OpeningDiagnostic[]
  /** Not part of the generated floor: only what the user adds gets into `items` */
  suggestions?: PlanSuggestion[]
}

export interface ImportOptions extends OpeningOptions {
  /** Simpler room shapes, without shallow recesses */
  cleanGeometry?: boolean
  /** In a flat above the street, whose outdoor rooms cannot be on the ground */
  aboveStreet?: boolean
}

/** A painted boundary opens the wall between two rooms when it covers all of it, and is reported from a smaller share on */
const VIRTUAL_COVERED = 0.85
const VIRTUAL_TOUCHED = 0.15
/** How far from the wall it may be painted, and the distance between the places that are looked at (m) */
const VIRTUAL_REACH = 0.18
const VIRTUAL_STEP = 0.1

/**
 * Type and floor of a generated room. A patio lies on the ground: a terrace would get a railing. In a flat above the
 * street, rooms of type 'garden' are drawn down on the street (apartment.ts > dropFloors), so there it is a terrace.
 */
function roomLook(space: DetectedSpaceType, name = '', aboveStreet = false): Pick<Room, 'type' | 'floor'> {
  switch (space) {
    case 'indoor': return { floor: indoorFloor(name) }
    case 'garage': return { type: 'garage', floor: 'concrete' }
    case 'balcony': return { type: 'balcony', floor: 'deck' }
    case 'patio': return { type: aboveStreet ? 'terrace' : 'garden', floor: 'paving' }
    case 'garden':
    case 'lawn': return { type: 'garden', floor: 'grass' }
  }
}

const hasCell = ({ data, width, height }: ImageData, matches: (data: Uint8ClampedArray, index: number) => boolean) => {
  for (let i = 0; i < width * height; i++) if (matches(data, i)) return true
  return false
}

/** The rooms as rectangles at the exact places of their walls; every room has at least one */
function roomParts(plan: ReferencePlan, detected: DetectedRoom[], regions: Run[][], mask: ImageData, { cells, nx, nz, dx, dz }: RoomGrid): Rect[][] {
  const depth = plan.width / plan.aspect
  // The grid only decides which rooms touch where: its lines go to the exact places of their walls
  const exact = exactPartition({
    cells, nx, nz,
    xs: Float64Array.from({ length: nx + 1 }, (_, line) => line * dx),
    zs: Float64Array.from({ length: nz + 1 }, (_, line) => line * dz),
  }, {
    regions, open: detected.map(room => isOutdoorSpace(spaceOf(room))),
    width: mask.width, height: mask.height, barrier: index => mask.data[index * 4 + 3] > 0,
  })
  const world = (column: number, row: number) => imageToWorld(plan, { x: exact.xs[column] / plan.width, y: exact.zs[row] / depth })
  // Whole millimetres: the same edge gets the same number in every room
  const round = (n: number) => Math.round(n * 1000) / 1000
  const parts: Rect[][] = detected.map(() => [])

  /** Stretches of one room in a row; the same stretch in the next row makes it deeper */
  interface Stretch { id: number; x: number; z: number; w: number; d: number }
  const add = ({ id, x, z, w, d }: Stretch) => {
    const a = world(x, z), b = world(x + w, z + d)
    const left = round(Math.min(a.x, b.x)), top = round(Math.min(a.z, b.z))
    parts[id - 1].push({ x: left, z: top, w: round(round(Math.max(a.x, b.x)) - left), d: round(round(Math.max(a.z, b.z)) - top) })
  }
  let open = new Map<string, Stretch>()
  for (let z = 0; z <= exact.nz; z++) {
    const next = new Map<string, Stretch>()
    for (let x = 0; z < exact.nz && x < exact.nx;) {
      const id = exact.cells[z * exact.nx + x], start = x++
      while (x < exact.nx && exact.cells[z * exact.nx + x] === id) x++
      if (!id) continue
      const key = `${id}:${start}:${x}`, above = open.get(key)
      next.set(key, above ? { ...above, d: above.d + 1 } : { id, x: start, z, w: x - start, d: 1 })
    }
    for (const [key, stretch] of open) if (!next.has(key)) add(stretch)
    open = next
  }
  return parts
}

/**
 * Painted boundaries divide rooms without a wall. A room's `open` list counts for all walls to a neighbor, so the painted
 * line must cover every one of them: otherwise a real wall between the same rooms would disappear as well.
 */
function openVirtualBoundaries(plan: ReferencePlan, rooms: Room[], mask: ImageData): { virtualBoundaries: number; unresolvedVirtualBoundary: boolean } {
  if (!hasCell(mask, isVirtualCell)) return { virtualBoundaries: 0, unresolvedVirtualBoundary: false }
  const { width, height, data } = mask
  const depth = plan.width / plan.aspect
  // Whole numbers: the plan is turned by quarter turns only
  const angle = Math.round(plan.rotation / 90) * Math.PI / 2, cos = Math.round(Math.cos(angle)), sin = Math.round(Math.sin(angle))
  const radius = Math.ceil(VIRTUAL_REACH / plan.width * width)
  const painted = (px: number, py: number) => {
    const column = Math.floor(px), row = Math.floor(py)
    for (let y = Math.max(0, row - radius); y <= Math.min(height - 1, row + radius); y++) {
      for (let x = Math.max(0, column - radius); x <= Math.min(width - 1, column + radius); x++) if (isVirtualCell(data, y * width + x)) return true
    }
    return false
  }
  type Run = ReturnType<typeof wallRuns>[number]
  /** Share of a wall that is painted */
  const covered = ({ a0, a1, line, horizontal }: Run) => {
    const count = Math.max(1, Math.ceil((a1 - a0) / VIRTUAL_STEP))
    let hits = 0
    for (let i = 0; i < count; i++) {
      const along = a0 + (i + 0.5) / count * (a1 - a0)
      const x = (horizontal ? along : line) - plan.x, z = (horizontal ? line : along) - plan.z
      if (painted((cos * x - sin * z + plan.width / 2) / plan.width * width, (sin * x + cos * z + depth / 2) / depth * height)) hits++
    }
    return hits / count
  }

  const pairs = new Map<string, { room: Room; neighbor: string; shares: number[] }>()
  for (const room of rooms) {
    for (const run of wallRuns(room, rooms, 'walls', true)) {
      if (!run.neighbor) continue
      const key = [room.id, run.neighbor].sort().join(':')
      const pair = pairs.get(key) ?? { room, neighbor: run.neighbor, shares: [] }
      pair.shares.push(covered(run))
      pairs.set(key, pair)
    }
  }
  let virtualBoundaries = 0, unresolved = false
  for (const { room, neighbor, shares } of pairs.values()) {
    if (shares.every(share => share >= VIRTUAL_COVERED)) {
      room.open = [...new Set([...(room.open ?? []), neighbor])]
      virtualBoundaries++
    } else if (shares.some(share => share > VIRTUAL_TOUCHED)) unresolved = true
  }
  return { virtualBoundaries, unresolvedVirtualBoundary: unresolved || !virtualBoundaries }
}

/** Rooms can only be built at right angles, and the rotation of the reference is never changed silently */
export function buildFloorPlanImport(plan: ReferencePlan, detected: DetectedRoom[], mask: ImageData, options: ImportOptions): FloorPlanImport {
  if (Math.abs(plan.rotation - Math.round(plan.rotation / 90) * 90) > 0.01) throw new UserError(t('Set reference rotation to a multiple of 90° before generating.'))
  const depth = plan.width / plan.aspect
  if (!(plan.width > 0 && depth > 0 && Number.isFinite(depth))) throw new UserError(t('Invalid reference scale.'))

  const regions = detected.map(room => regionRuns(room.regionPath))
  const wallAt = (x: number, z: number, nx: number, nz: number) => {
    const column = Math.min(mask.width - 1, Math.floor((x + 0.5) / nx * mask.width))
    const row = Math.min(mask.height - 1, Math.floor((z + 0.5) / nz * mask.height))
    return mask.data[(row * mask.width + column) * 4 + 3] > 0
  }
  const grid = buildRoomGrid(regions, plan.width, depth, wallAt, options.cleanGeometry === true)
  const parts = roomParts(plan, detected, regions, mask, grid)
  if (parts.some(list => !list.length)) throw new UserError(t('Some detected rooms are too small to convert at this resolution.'))
  const rooms = detected.map((room, i): Room => {
    const [main, ...more] = parts[i].sort((a, b) => b.w * b.d - a.w * a.d)
    return {
      ...main,
      id: uid('room'),
      name: room.name || t('Room {n}', { n: room.id }),
      ...roomLook(spaceOf(room), room.name, options.aboveStreet),
      ...(more.length ? { parts: more } : {}),
    }
  })

  const boundaries = openVirtualBoundaries(plan, rooms, mask)
  // Painted openings are always placed
  if (!options.doors && !options.windows && !hasCell(mask, isOpeningCell)) return { rooms, items: [], skippedOpenings: 0, ...boundaries }
  const { openingDiagnostics, ...openings } = placeOpenings(plan, rooms, mask, options)
  return { rooms, ...openings, ...boundaries, openingDiagnostics }
}

export async function readOpeningMask(url: string): Promise<ImageData> {
  const image = new Image()
  image.src = url
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Unable to read detection mask.')
  context.drawImage(image, 0, 0)
  return context.getImageData(0, 0, canvas.width, canvas.height)
}
