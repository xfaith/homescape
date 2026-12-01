import type { DetectedPixels } from './floorPlanCleanup'
import type { DetectedRoom } from './floorPlanDetection'
import { floodFill, forEachRun, type FloodArea } from './floorPlanFlood'
import { STROKE_KIND } from './floorPlanStrokes'

/*
 * Rooms: the closed areas between the barriers. Pure pixel work for the worker.
 */

/** A door takes at least this much of a closet's outline (m) */
const CLOSET_DOOR = 0.4
/** Smallest left out area that is counted (m²): below are gaps in letters and lines */
const MIN_SKIPPED = 0.3
/** A window has the outside at most this far away (m), with at most this much drawn wall in between */
const OUTSIDE_REACH = 0.35
const OUTSIDE_RAIL = 0.06

export interface FoundRooms {
  rooms: DetectedRoom[]
  skippedAt: { x: number; y: number }[]
  closets: number
  /** Cells outside the home */
  exterior: Uint8Array
}

/** Its exact area as rectangles in a 1000 x 1000 space, and a place inside it for its label */
function outlineOf({ cells, x0, y0, x1, y1 }: FloodArea, width: number, height: number) {
  const scaleX = 1000 / width, scaleY = 1000 / height
  const centerX = (x0 + x1) / 2, centerY = (y0 + y1) / 2
  const parts: string[] = []
  let labelX = centerX, labelY = centerY, closest = Infinity
  forEachRun(cells, width, (x, y, length) => {
    const runWidth = length * scaleX
    parts.push(`M${x * scaleX} ${y * scaleY}h${runWidth}v${scaleY}h${-runWidth}Z`)
    const candidate = Math.max(x, Math.min(x + length - 1, centerX))
    const distance = Math.hypot(candidate - centerX, y - centerY)
    if (distance < closest) {
      closest = distance
      labelX = candidate
      labelY = y
    }
  })
  return { regionPath: parts.join(' '), labelX: (labelX + 0.5) / width, labelY: (labelY + 0.5) / height }
}

/** `provenDoors` marks doors with a symbol. `isRoom` decides by area and size (in pixels). */
export function findRooms(
  { width, height, metersPerPixel, barrier, manual, radius }: DetectedPixels,
  provenDoors: Uint8Array,
  isRoom: (area: number, width: number, height: number) => boolean,
): FoundRooms {
  const total = width * height
  const visited = new Uint8Array(total)
  const found: FoundRooms = { rooms: [], skippedAt: [], closets: 0, exterior: new Uint8Array(total) }
  const flood = floodFill(width, height)
  const take = (index: number) => {
    if (visited[index] || barrier[index]) return false
    visited[index] = 1
    return true
  }
  /** Whether a cell this far away in one of the four directions has a value */
  const beside = (cells: Uint8Array, value: number, index: number, distance: number) => {
    const x = index % width, y = (index - x) / width
    return (x >= distance && cells[index - distance] === value) || (x < width - distance && cells[index + distance] === value)
      || (y >= distance && cells[index - distance * width] === value) || (y < height - distance && cells[index + distance * width] === value)
  }

  for (let start = 0; start < total; start++) {
    const area = flood(start, take)
    if (!area) continue
    const { cells, x0, y0, x1, y1 } = area
    if (area.edge) {
      for (const index of cells) found.exterior[index] = 1
      continue
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1
    const areaM = cells.length * metersPerPixel * metersPerPixel

    if (!isRoom(cells.length, w, h)) {
      if (areaM < MIN_SKIPPED) continue
      found.skippedAt.push({ x: (x0 + x1 + 1) / 2 / width, y: (y0 + y1 + 1) / 2 / height })
      let atDoor = 0
      for (const index of cells) if (beside(provenDoors, 1, index, radius + 2)) atDoor++
      if (atDoor * metersPerPixel >= CLOSET_DOOR) found.closets++
      continue
    }

    // Everything outside was left out above, so only the enclosed side of an outdoor boundary becomes an outdoor area
    const outdoor = manual !== null && cells.some(index => beside(manual, STROKE_KIND.outdoor, index, 1))
    found.rooms.push({
      id: found.rooms.length + 1,
      x: x0 / width,
      y: y0 / height,
      width: w / width,
      height: h / height,
      widthM: w * metersPerPixel,
      depthM: h * metersPerPixel,
      area: areaM,
      confidence: cells.length / (w * h),
      ...outlineOf(area, width, height),
      ...(outdoor ? { spaceType: 'patio' as const } : {}),
    })
  }
  return found
}

/**
 * Windows between rooms exist, but some plan types rather leave them out: a guessed window without the outside nearby
 * becomes a repair, so it still closes its room.
 */
export function windowsToOutside({ width, height, metersPerPixel, structural, windows, repairs }: DetectedPixels, exterior: Uint8Array): void {
  const reach = Math.max(2, Math.min(40, Math.ceil(OUTSIDE_REACH / metersPerPixel)))
  const rail = Math.max(2, Math.round(OUTSIDE_RAIL / metersPerPixel))
  const guessed = windows.slice()
  const seesOutside = (x: number, y: number, dx: number, dy: number) => {
    let solid = 0
    for (let step = 1; step <= reach; step++) {
      const nx = x + dx * step, ny = y + dy * step
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) return false
      const next = ny * width + nx
      if (structural[next] && !guessed[next]) solid++
      if (solid > rail) return false
      if (exterior[next]) return true
    }
    return false
  }
  for (let index = 0; index < guessed.length; index++) {
    if (!guessed[index]) continue
    const x = index % width, y = (index - x) / width
    if (seesOutside(x, y, 1, 0) || seesOutside(x, y, -1, 0) || seesOutside(x, y, 0, 1) || seesOutside(x, y, 0, -1)) continue
    windows[index] = 0
    repairs[index] = 1
  }
}
