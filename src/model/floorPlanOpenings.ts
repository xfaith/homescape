import { doorWidth, HINGED_DOOR, isSlidingDoor, isWallOpening, SLIDING_DOOR, STANDARD_DOOR_WALL_MIN, WALL_OPENING } from './catalog'
import { imageToWorld } from './floorPlanCoordinates'
import type { DoorBox, DoorSymbol, DoorSymbolReader } from './floorPlanDoors'
import { floodFill } from './floorPlanFlood'
import { openingKind, type OpeningKind } from './floorPlanMask'
import { APERTURE_INSET, doorSides, inRoom, WALL_IN, wallRuns } from './geometry'
import { uid } from './ids'
import type { ReferencePlan } from './referencePlan'
import { checkItem } from './rules'
import type { Item, Room } from './types'

/*
 * Turns the openings of the detection mask into doors and windows on the walls of the generated rooms. Every one has to
 * pass the normal placement rules.
 */

export interface OpeningOptions {
  doors: boolean
  windows: boolean
  narrowOpenings?: boolean
  adaptiveDoorWidths?: boolean
  strictOpenings?: boolean
  /** Reads where a door's hinge is and how it opens from the image; without it, and where nothing is drawn, rules decide */
  symbols?: DoorSymbolReader
}

export type OpeningDiagnosticReason = 'accepted' | 'invalid-shape' | 'strict-filter' | 'no-wall' | 'overlap' | 'blocked'

export interface OpeningDiagnostic {
  kind: 'door' | 'window' | 'wall-opening'
  reason: OpeningDiagnosticReason
  widthM: number
  thicknessM: number
  imageX: number
  imageY: number
}

export interface OpeningCandidateCounts { doors: number; windows: number; wallOpenings: number }

/** Smaller areas of one color are leftovers of other shapes (cells) */
const MIN_CELLS = 4
/** Shortest opening (m), and how much longer than thick it is */
const MIN_SPAN = 0.5
const MIN_RATIO = 1.35
/** The stricter limits that can be chosen */
const STRICT = { thickness: 0.65, door: { span: 0.55, ratio: 1.5 }, window: { span: 0.6, ratio: 1.8 } }
/** Longest distance to the wall, and longest move along it to fit (m) */
const REACH = { wall: 0.35, along: 0.18 }
const STRICT_REACH = { wall: 0.3, along: 0.15 }
/**
 * A window detected farther than this inside its room (m) is furniture along the wall: an outer wall lies at and beyond
 * the boundary. Doors are often found together with their swing, which does reach into the room.
 */
const MAX_INWARD = 0.1
/** Doors farther apart than this cannot share a swing area (m) */
const SWING_REACH = 3
/** Most partial combinations of swings that are tried; beyond it the new door is refused instead of freezing the page */
const SWING_SEARCH_BUDGET = 4096

interface OpeningArea {
  kind: Exclude<OpeningKind, 0>
  box: DoorBox
  cells: number
}

/** Connected cells of the same opening color */
function openingAreas({ width, height, data }: ImageData): OpeningArea[] {
  const seen = new Uint8Array(width * height)
  const flood = floodFill(width, height)
  const areas: OpeningArea[] = []
  for (let start = 0; start < seen.length; start++) {
    const kind = seen[start] ? 0 : openingKind(data, start)
    if (!kind) continue
    const { cells, x0, y0, x1, y1 } = flood(start, index => {
      if (seen[index] || openingKind(data, index) !== kind) return false
      seen[index] = 1
      return true
    })!
    if (cells.length >= MIN_CELLS) areas.push({ kind, box: { x0, y0, x1, y1 }, cells: cells.length })
  }
  return areas
}

/** Counts the openings right after the detection, before any is placed */
export function countOpeningCandidates(mask: ImageData): OpeningCandidateCounts {
  const counts: OpeningCandidateCounts = { doors: 0, windows: 0, wallOpenings: 0 }
  for (const { kind } of openingAreas(mask)) {
    if (kind === 1) counts.doors++
    else if (kind === 2) counts.windows++
    else counts.wallOpenings++
  }
  return counts
}

const isHinged = (item: Item) => item.kind === 'door' && !isWallOpening(item) && !isSlidingDoor(item)

function doorFitsSwing(door: Item, rooms: Room[], swing: 'in' | 'out') {
  const width = doorWidth(door)
  const fx = Math.sin(door.rot), fz = Math.cos(door.rot)
  const room = swing === 'in' ? doorSides(door, rooms).front : doorSides(door, rooms).back
  if (!room) return false
  const sign = swing === 'in' ? 1 : -1
  for (const along of [-width / 2 + 0.02, 0, width / 2 - 0.02]) {
    for (const depth of [0.06, width * 0.45, width - 0.05]) {
      const x = door.x - fx * APERTURE_INSET + fx * depth * sign + Math.cos(door.rot) * along
      const z = door.z - fz * APERTURE_INSET + fz * depth * sign - Math.sin(door.rot) * along
      if (!inRoom(room, x, z)) return false
    }
  }
  return true
}

/**
 * Finds swings for a group of hinged doors. Taking the first one that fits could refuse a later door at a tight junction,
 * although both fit when an earlier door opens the other way. The doors' own directions are tried first. The normal
 * placement rules check the whole group; null when nothing fits.
 */
export function fitDoorSwingCombination(rooms: Room[], fixedItems: Item[], doors: Item[]): Item[] | null {
  const hinged = doors.filter(isHinged)
  const choices = hinged.map(door => {
    const preferred = door.swing ?? 'in'
    return ([preferred, preferred === 'in' ? 'out' : 'in'] as const).filter(swing => doorFitsSwing(door, rooms, swing))
  })
  if (choices.some(choice => !choice.length)) return null
  let budget = SWING_SEARCH_BUDGET
  const assigned: Item[] = []
  const search = (index: number): Item[] | null => {
    if (index === hinged.length) return assigned.map(door => ({ ...door }))
    for (const swing of choices[index]) {
      if (--budget < 0) return null
      assigned.push({ ...hinged[index], swing })
      // Checked after every door, which ends combinations early that cannot fit
      const trial = { id: 'import-preview', name: '', rooms, items: [...fixedItems, ...assigned] }
      const result = assigned.every(door => checkItem(trial, door, door.id).ok) ? search(index + 1) : null
      if (result) return result
      assigned.pop()
    }
    return null
  }
  return search(0)
}

type Wall = ReturnType<typeof wallRuns>[number]

/** What an opening can become. `forced`: the user painted it, so it may go on any wall. */
interface Variant {
  width: number
  type: 'hinged' | 'sliding' | 'opening' | 'window'
  forced?: boolean
}

const in5cm = (n: number) => Math.round(n * 20) / 20
const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n))

/** In the order they are tried */
function variantsOf(kind: OpeningArea['kind'], span: number, { adaptiveDoorWidths, narrowOpenings }: OpeningOptions): Variant[] {
  if (kind === 3) return [{ width: clamp(in5cm(span), WALL_OPENING.min, WALL_OPENING.max), type: 'opening', forced: true }]
  if (kind === 2) return [{ width: clamp(in5cm(span), 0.5, 3), type: 'window' }]
  const variants: Variant[] = []
  // Wider than any hinged door: a patio door outside, an open passage inside
  if (span > HINGED_DOOR.max + 0.1) {
    variants.push(
      { width: clamp(in5cm(span), SLIDING_DOOR.min, SLIDING_DOOR.max), type: 'sliding' },
      { width: clamp(in5cm(span), WALL_OPENING.min, WALL_OPENING.max), type: 'opening' },
    )
  }
  // The normal width comes first, then smaller doors, then the passage without a door that can be chosen
  variants.push({ width: 1, type: 'hinged' })
  if (adaptiveDoorWidths) for (const width of [0.9, 0.8, 0.7, 0.6]) if (width <= Math.max(0.6, span + 0.1)) variants.push({ width, type: 'hinged' })
  if (narrowOpenings && span >= 0.55) variants.push({ width: clamp(Math.floor(span * 20) / 20, 0.6, 0.9), type: 'opening' })
  return variants
}

function fitsWall({ type, forced }: Variant, wall: Wall) {
  if (forced) return true
  if (wall.half) return false
  return type === 'hinged' || (type === 'opening' ? wall.interior : !wall.interior)
}

const shapeOf = ({ type, width }: Variant): Partial<Item> =>
  type === 'window' ? { len: width, fixed: true }
  : type === 'hinged' ? (width === 1 ? {} : { len: width })
  : { variant: type, len: width }

export interface PlacedOpenings {
  items: Item[]
  skippedOpenings: number
  filteredOpenings: number
  openingDiagnostics: OpeningDiagnostic[]
}

/** The plan has to be turned by quarter turns only */
export function placeOpenings(plan: ReferencePlan, rooms: Room[], mask: ImageData, options: OpeningOptions): PlacedOpenings {
  const depth = plan.width / plan.aspect
  const world = (x: number, z: number) => imageToWorld(plan, { x: x / plan.width, y: z / depth })
  const upright = Math.round(plan.rotation / 90) % 2 === 0
  // Walls to different neighbors stay apart, so an opening never reaches across a junction
  const walls = rooms.flatMap(room => wallRuns(room, rooms, 'walls', true))
  const items: Item[] = []
  const level = { id: 'import-preview', name: '', rooms, items }
  const result: PlacedOpenings = { items, skippedOpenings: 0, filteredOpenings: 0, openingDiagnostics: [] }
  const placed: { horizontal: boolean; line: number; u: number; width: number }[] = []
  // An image that changed since the detection no longer fits the mask
  const symbols = options.symbols?.width === mask.width && options.symbols.height === mask.height ? options.symbols : undefined

  const areas = openingAreas(mask)
    .filter(({ kind }) => (kind === 1 ? options.doors : kind === 2 ? options.windows : true))
    // Windows last: they must not take the space that a door needs
    .sort((a, b) => (a.kind === 2 ? 1 : 0) - (b.kind === 2 ? 1 : 0) || b.cells - a.cells)

  for (const { kind, box } of areas) {
    const { x0, y0, x1, y1 } = box
    const w = (x1 - x0 + 1) / mask.width * plan.width, d = (y1 - y0 + 1) / mask.height * depth
    const mx = (x0 + x1 + 1) / 2 / mask.width * plan.width, mz = (y0 + y1 + 1) / 2 / mask.height * depth
    const span = Math.max(w, d), thickness = Math.min(w, d)
    const report = (reason: OpeningDiagnosticReason, widthM = span) => result.openingDiagnostics.push({
      kind: kind === 1 ? 'door' : kind === 2 ? 'window' : 'wall-opening',
      widthM, thicknessM: thickness, imageX: mx / plan.width, imageY: mz / depth, reason,
    })
    if (span < MIN_SPAN || span / thickness < MIN_RATIO || (kind === 1 && span > SLIDING_DOOR.max + 0.2)) {
      report('invalid-shape')
      result.skippedOpenings++
      continue
    }
    const strict = kind === 2 ? STRICT.window : STRICT.door
    if (kind !== 3 && options.strictOpenings && (span / thickness < strict.ratio || thickness > STRICT.thickness || span < strict.span)) {
      report('strict-filter')
      result.filteredOpenings++
      continue
    }

    const p = world(mx, mz)
    const horizontal = (w >= d) === upright
    const symbol = kind === 1 ? symbols?.read(box) ?? null : null
    const { toHinge, toOpen } = directionsOf(symbol, w >= d, (x, z) => {
      const point = world(mx + x, mz + z)
      return { x: point.x - p.x, z: point.z - p.z }
    })
    const reach = kind === 3 || !options.strictOpenings ? REACH : STRICT_REACH
    let accepted = false, duplicate = false, foundWall = false
    for (const variant of variantsOf(kind, span, options)) {
      if (accepted || duplicate) break
      const { width, type } = variant
      const half = width / 2 + WALL_IN + 0.03
      // A normal door needs the normal wall; narrower ones are there for shorter walls
      const minimumWall = type !== 'hinged' ? 2 * half : width >= 1 ? Math.max(2 * half, STANDARD_DOOR_WALL_MIN) : 2 * half + 0.02
      const along = horizontal ? p.x : p.z, across = horizontal ? p.z : p.x
      const candidates = walls.filter(wall => wall.horizontal === horizontal && fitsWall(variant, wall) && wall.a1 - wall.a0 >= minimumWall).map(wall => {
        const u = Math.max(wall.a0 + half, Math.min(wall.a1 - half, along))
        const inward = wall.side === 'back' || wall.side === 'left' ? across - wall.line : wall.line - across
        return { wall, u, distance: Math.hypot(across - wall.line, along - u), shift: Math.abs(along - u), inward }
      }).filter(c => (kind !== 2 || c.inward <= MAX_INWARD) && c.distance <= reach.wall && c.shift <= reach.along).sort((a, b) => a.distance - b.distance)
      if (candidates.length) foundWall = true

      for (const { wall, u } of candidates) {
        if (placed.some(q => q.horizontal === horizontal && Math.abs(q.line - wall.line) < 0.06 && Math.abs(q.u - u) < (q.width + width) / 2 + 0.08)) {
          duplicate = true
          continue
        }
        const rot = wall.side === 'back' ? 0 : wall.side === 'front' ? Math.PI : wall.side === 'left' ? Math.PI / 2 : -Math.PI / 2
        const fx = Math.sin(rot), fz = Math.cos(rot)
        const item: Item = {
          id: uid('it'),
          kind: kind === 2 ? 'window' : 'door',
          x: (horizontal ? u : wall.line) + fx * APERTURE_INSET,
          z: (horizontal ? wall.line : u) + fz * APERTURE_INSET,
          rot,
          ...shapeOf(variant),
        }
        if (type === 'hinged') {
          // Seen from the room of the door, left is toward (-cos, sin). Without a symbol the hinge is at the closer end of the wall.
          item.hinge = toHinge ? (toHinge.z * fx - toHinge.x * fz > 0 ? 'left' : 'right')
            : (u - wall.a0 < wall.a1 - u) === (fz - fx > 0) ? 'left' : 'right'
          // Only tried first: where the door does not fit like that, it opens the other way
          if (toOpen) item.swing = toOpen.x * fx + toOpen.z * fz > 0 ? 'in' : 'out'
          // Together with the doors near it. Not with all of them: the number of combinations would explode.
          const near = items.filter(other => isHinged(other) && Math.hypot(other.x - item.x, other.z - item.z) < SWING_REACH)
          const fitted = fitDoorSwingCombination(rooms, items.filter(other => !near.includes(other)), [...near, item])
          if (!fitted) continue
          near.forEach((other, i) => { other.swing = fitted[i].swing })
          item.swing = fitted[near.length].swing
        }
        if (!checkItem(level, item).ok) continue
        placed.push({ horizontal, line: wall.line, u, width })
        items.push(item)
        report('accepted', width)
        accepted = true
        break
      }
    }
    if (!accepted) {
      report(duplicate ? 'overlap' : foundWall ? 'blocked' : 'no-wall')
      if (!duplicate) result.skippedOpenings++
    }
  }
  return result
}

/** Where a door's drawn hinge is and where it opens to, seen from its middle. `turn` takes directions of the image to the plan. */
function directionsOf(symbol: DoorSymbol | null, alongX: boolean, turn: (x: number, z: number) => { x: number; z: number }) {
  if (!symbol) return { toHinge: null, toOpen: null }
  const end = symbol.hinge === 'low' ? -1 : 1
  return {
    toHinge: symbol.hinge ? (alongX ? turn(end, 0) : turn(0, end)) : null,
    toOpen: alongX ? turn(0, symbol.side) : turn(symbol.side, 0),
  }
}
