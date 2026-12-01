import { imageToWorld } from './floorPlanCoordinates'
import type { DetectionInput } from './floorPlanDetection'
import type { FloorPlanImport, PlanSuggestion } from './floorPlanImport'
import { brightnessOf, darkWalls } from './floorPlanPolarity'
import { findStairs, type FoundStairs } from './floorPlanStairs'
import { isOutdoor, roomAt } from './geometry'
import { uid } from './ids'
import type { ReferencePlan } from './referencePlan'
import { checkItem } from './rules'
import type { Item } from './types'

/*
 * Things that were found on the plan and could be added to the generated floor, so far only stairs. They are never added by
 * themselves: the user adds each one, and it has to pass the normal placement rules like everything else. They belong to
 * the preview and are not stored.
 */

/** They may move this far to fit, along and across the flight (m) */
const MOVE = { along: 0.6, across: 0.2 }
const STEP = 0.05
/** Two flights closer than this (m), beside each other over this share, are one staircase with a landing */
const FLIGHTS = { apart: 0.4, beside: 0.5 }

/** A staircase with a landing has another shape, and which way it turns is not known: neither of its flights is suggested */
function isSingle(stairs: FoundStairs, all: FoundStairs[], metersPerPixel: number) {
  const sides = ({ box, alongX }: FoundStairs) => (alongX ? { from: box.x0, to: box.x1, low: box.y0, high: box.y1 } : { from: box.y0, to: box.y1, low: box.x0, high: box.x1 })
  const a = sides(stairs)
  return all.every(other => {
    if (other === stairs || other.alongX !== stairs.alongX) return true
    const b = sides(other)
    const beside = Math.min(a.to, b.to) - Math.max(a.from, b.from), apart = Math.max(a.low, b.low) - Math.min(a.high, b.high)
    return apart * metersPerPixel > FLIGHTS.apart || beside < Math.min(a.to - a.from, b.to - b.from) * FLIGHTS.beside
  })
}

/** The closest place near the drawing where the stairs fit in a room; null when there is none */
function fit(item: Item, { rooms, items }: Pick<FloorPlanImport, 'rooms' | 'items'>): Item | null {
  const level = { id: 'import-preview', name: '', rooms, items }
  const moves: { along: number; across: number }[] = []
  const steps = (reach: number) => Math.round(reach / STEP)
  for (let i = -steps(MOVE.along); i <= steps(MOVE.along); i++) {
    for (let j = -steps(MOVE.across); j <= steps(MOVE.across); j++) moves.push({ along: i * STEP, across: j * STEP })
  }
  moves.sort((a, b) => Math.hypot(a.along, a.across) - Math.hypot(b.along, b.across))
  const sin = Math.sin(item.rot), cos = Math.cos(item.rot)
  for (const { along, across } of moves) {
    const moved = { ...item, x: item.x + sin * along + cos * across, z: item.z + cos * along - sin * across }
    const room = roomAt(rooms, moved.x, moved.z)
    if (room && !isOutdoor(room) && checkItem(level, moved).ok) return moved
  }
  return null
}

/**
 * What could be added to a generated floor. Steps outside are left out. Always straight stairs of the normal size, also
 * where the drawn ones are smaller: the 3D model (kit/outdoor.tsx > Stairs) has only that size, so with another one it
 * would no longer match the space it takes and the hole in the floor above.
 */
export function suggestItems(plan: ReferencePlan, { pixels, width, height, widthM }: DetectionInput, wallColor: 'dark' | 'light' | undefined, preview: Pick<FloorPlanImport, 'rooms' | 'items'>): PlanSuggestion[] {
  const metersPerPixel = widthM / width
  const found = findStairs(brightnessOf(darkWalls(pixels, wallColor)), width, height, metersPerPixel)
  return found.filter(stairs => isSingle(stairs, found, metersPerPixel)).flatMap((stairs): PlanSuggestion[] => {
    const { box: { x0, y0, x1, y1 }, alongX } = stairs
    const center = { x: (x0 + x1 + 1) / 2 / width, y: (y0 + y1 + 1) / 2 / height }
    const middle = imageToWorld(plan, center)
    const room = roomAt(preview.rooms, middle.x, middle.z)
    if (!room || isOutdoor(room)) return []
    // Local z runs along the flight
    const ahead = imageToWorld(plan, { x: center.x + (alongX ? 0.01 : 0), y: center.y + (alongX ? 0 : 0.01) })
    const rot = Math.round(Math.atan2(ahead.x - middle.x, ahead.z - middle.z) / (Math.PI / 2)) * (Math.PI / 2)
    const item: Item = { id: uid('it'), kind: 'stairs', ...middle, rot }
    const fitted = fit(item, preview)
    return [{ item: fitted ?? item, fits: fitted !== null }]
  })
}

export const isAdded = (preview: FloorPlanImport, id: string) => preview.items.some(item => item.id === id)

/** Adds a suggestion, or takes it out again. Null when it no longer fits, such as after a door was changed. */
export function toggleSuggestion(preview: FloorPlanImport, id: string): FloorPlanImport | null {
  const suggestion = preview.suggestions?.find(entry => entry.item.id === id)
  if (!suggestion) return null
  if (isAdded(preview, id)) return { ...preview, items: preview.items.filter(item => item.id !== id) }
  const item = fit(suggestion.item, preview)
  if (!item) return null
  return {
    ...preview,
    items: [...preview.items, item],
    suggestions: preview.suggestions!.map(entry => (entry === suggestion ? { item, fits: true } : entry)),
  }
}

/** Turns a suggestion around: the drawing does not always show which end is up. It needs the same space. */
export function turnSuggestion(preview: FloorPlanImport, id: string): FloorPlanImport {
  const turn = (item: Item): Item => (item.id === id ? { ...item, rot: (item.rot + Math.PI) % (2 * Math.PI) } : item)
  return { ...preview, items: preview.items.map(turn), suggestions: preview.suggestions?.map(entry => ({ ...entry, item: turn(entry.item) })) }
}
