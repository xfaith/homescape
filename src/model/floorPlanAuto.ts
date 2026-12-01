import { DETECTION_PRESETS, DOORWAY_RGB, type DetectedRoom, type DetectionPreset, type PixelDetection } from './floorPlanDetection'
import { regionRuns } from './floorPlanRegions'

/*
 * Automatic plan type: every type is tried and the most plausible results are offered. No score can know which result is
 * right (a plan with a wall missing looks as tidy as the correct one), so the user always chooses between results that
 * really differ. The number of rooms alone says nothing: noise makes the most rooms.
 */

/** Results offered at most */
export const MAX_CHOICES = 3
/** Regions below this size (m²) are more often furniture or text than rooms */
const TINY_ROOM = 2.5
/** A page frame leaves at least this much space around the plan on every side, as a share of the image */
const FRAME_GAP = 0.01
/** Results that score below this share of the best one are not worth offering */
const MIN_SHARE_OF_BEST = 0.7

/** Deepest wall a door is looked for in, and how much of a door must be seen (m) */
const DOOR_DEPTH = 0.5
const MIN_DOOR = 0.4
/** No wall is this thick in both directions (m): such a block is furniture that was taken for a wall */
const BLOCK = 0.5
/** How much a result loses for each share of its walls that is the inside of such blocks, up to this share */
const BLOCK_WEIGHT = 0.5
const MAX_BLOCKS = 0.3

const surrounds = (frame: DetectedRoom, room: DetectedRoom) =>
  room.x > frame.x + FRAME_GAP && room.y > frame.y + FRAME_GAP && room.x + room.width < frame.x + frame.width - FRAME_GAP && room.y + room.height < frame.y + frame.height - FRAME_GAP

export interface DetectionMeasures {
  rooms: number
  /** Pixels inside the outer walls; leaks to the outside make it small */
  enclosed: number
  /** Share of the enclosed area that is rooms, and walls */
  roomShare: number
  wallShare: number
  /** Share of the wall pixels that belong to the largest connected wall */
  continuity: number
  /** Share of the wall pixels around which everything is wall, farther than walls are thick */
  blocks: number
  /** How rectangular the rooms are, weighted by area */
  fill: number
  /** Share of regions that are tiny or were left out, without closets that have a door */
  noise: number
  /** One region goes all the way around the others: the frame of the page, not a room */
  framed: boolean
  /** Share of the rooms that have a door */
  access: number
}

/** Measures of one result; runs where the detection ran, since it looks at every pixel */
export function measureDetection({ rooms, mask, width, height, skippedAt, closets = 0, widthM }: PixelDetection): DetectionMeasures {
  const total = width * height
  const queue = new Int32Array(total)
  const seen = new Uint8Array(total)
  const wall = (i: number) => mask[i * 4 + 3] > 0
  const wallAt = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && wall(y * width + x)
  const flood = (start: number, walls: boolean) => {
    let head = 0, tail = 0
    const add = (i: number) => {
      if (!seen[i] && wall(i) === walls) {
        seen[i] = 1
        queue[tail++] = i
      }
    }
    add(start)
    while (head < tail) {
      const i = queue[head++]
      const x = i % width
      if (x > 0) add(i - 1)
      if (x < width - 1) add(i + 1)
      if (i >= width) add(i - width)
      if (i < total - width) add(i + width)
    }
    return tail
  }
  let outside = 0
  for (let x = 0; x < width; x++) outside += flood(x, false) + flood(total - 1 - x, false)
  for (let y = 0; y < height; y++) outside += flood(y * width, false) + flood(y * width + width - 1, false)
  let walls = 0, connected = 0
  for (let i = 0; i < total; i++) {
    if (!wall(i)) continue
    walls++
    if (!seen[i]) connected = Math.max(connected, flood(i, true))
  }
  // Wall pixels around, counted over squares
  const sums = new Int32Array((width + 1) * (height + 1))
  for (let y = 0; y < height; y++) {
    for (let x = 0, row = 0; x < width; x++) {
      if (wall(y * width + x)) row++
      sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1] + row
    }
  }
  const half = Math.max(2, Math.round((BLOCK / 2) * (width / widthM))), square = (2 * half + 1) ** 2
  let solid = 0
  for (let y = half; y < height - half; y++) {
    for (let x = half; x < width - half; x++) {
      const top = (y - half) * (width + 1), bottom = (y + half + 1) * (width + 1)
      if (sums[bottom + x + half + 1] - sums[top + x + half + 1] - sums[bottom + x - half] + sums[top + x - half] === square) solid++
    }
  }
  // Door cells next to a room, up to the depth of a wall away; one door wide enough to walk through is enough
  const meters = widthM / width
  const depth = Math.ceil(DOOR_DEPTH / meters)
  const doorCell = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false
    const i = (y * width + x) * 4
    return mask[i + 3] > 0 && DOORWAY_RGB.every((value, channel) => mask[i + channel] === value)
  }
  const hasDoor = (room: PixelDetection['rooms'][number]) => {
    let cells = 0
    for (const [x, y, w, h] of regionRuns(room.regionPath)) {
      const left = Math.round((x * width) / 1000), right = Math.round(((x + w) * width) / 1000) - 1
      const row = Math.round((y * height) / 1000), rows = Math.max(1, Math.round((h * height) / 1000))
      for (let line = row; line < row + rows; line++) {
        for (let step = 1; step <= depth; step++) if (doorCell(left - step, line) || doorCell(right + step, line)) { cells++; break }
        for (let at = left; at <= right; at++) {
          for (const direction of [-1, 1]) {
            // Only from the edge of the room: the next cell is a wall or an opening
            if (!wallAt(at, line + direction)) continue
            for (let step = 1; step <= depth; step++) if (doorCell(at, line + direction * step)) { cells++; break }
          }
        }
      }
      if (cells * meters >= MIN_DOOR) return true
    }
    return false
  }
  const pixelArea = meters ** 2
  const enclosed = total - outside
  const roomArea = rooms.reduce((sum, room) => sum + room.area, 0)
  const regions = rooms.length + skippedAt.length - closets
  const share = (area: number) => (enclosed ? area / pixelArea / enclosed : 0)
  return {
    rooms: rooms.length,
    enclosed,
    roomShare: share(roomArea),
    wallShare: enclosed ? walls / enclosed : 0,
    continuity: walls ? connected / walls : 0,
    blocks: walls ? solid / walls : 0,
    fill: roomArea ? rooms.reduce((sum, room) => sum + room.area * Math.min(1, room.confidence), 0) / roomArea : 0,
    noise: regions ? (skippedAt.length - closets + rooms.filter(room => room.area < TINY_ROOM).length) / regions : 1,
    framed: rooms.some(room => rooms.length > 1 && rooms.every(other => other === room || surrounds(room, other))),
    access: rooms.length ? rooms.filter(room => hasDoor(room)).length / rooms.length : 0,
  }
}

/** 0 to 1. `reference` is the enclosed area of the most complete plausible result. */
export function scoreDetection(m: DetectionMeasures, reference: number): number {
  if (!m.rooms) return 0
  // Enough rooms for a home is plausible; more rooms are no better
  const plausible = m.rooms === 1 ? 0.45 : m.rooms === 2 ? 0.75 : m.rooms === 3 ? 0.9 : 1
  const complete = reference ? Math.min(1, m.enclosed / reference) : 0
  const thin = m.wallShare <= 0.35 ? 1 : Math.max(0, 1 - (m.wallShare - 0.35) * 3)
  const frame = m.framed ? 0.6 : 1
  const blocks = 1 - BLOCK_WEIGHT * Math.min(MAX_BLOCKS, m.blocks)
  return plausible * frame * blocks * (0.28 * complete + 0.18 * Math.min(1, m.roomShare / 0.8) + 0.12 * m.continuity + 0.12 * m.fill + 0.1 * thin + 0.1 * (1 - m.noise) + 0.1 * m.access)
}

/**
 * Added for every other plan type that found the same rooms. Tidy results often score alike; types that work differently
 * rarely agree on a mistake. Small, so it only decides between results that are about equally good.
 */
const AGREEMENT = 0.01
/** Filling spaces between lines is itself a guess, so that type must be clearly better than the others to come first */
const FILLED_HANDICAP = 0.03

export interface RankedDetection {
  preset: DetectionPreset
  result: PixelDetection
  score: number
}

/** Same rooms in the same places, up to a few pixels: offering both would be a choice without a difference */
export function sameResult(a: Pick<PixelDetection, 'rooms'>, b: Pick<PixelDetection, 'rooms'>): boolean {
  if (a.rooms.length !== b.rooms.length) return false
  const left = [...b.rooms]
  return a.rooms.every(room => {
    const index = left.findIndex(other => Math.abs(other.labelX - room.labelX) < 0.05 && Math.abs(other.labelY - room.labelY) < 0.05 && Math.abs(other.area / room.area - 1) < 0.15)
    if (index < 0) return false
    left.splice(index, 1)
    return true
  })
}

/** The best results that differ from each other, best first; empty when no type found a room */
export function rankDetections(tried: { preset: DetectionPreset; result: PixelDetection; measures: DetectionMeasures }[]): RankedDetection[] {
  const found = tried.filter(entry => entry.measures.rooms > 0)
  const reference = Math.max(0, ...found.filter(entry => !entry.measures.framed).map(entry => entry.measures.enclosed))
    || Math.max(0, ...found.map(entry => entry.measures.enclosed))
  const ranked = found
    .map(({ preset, result, measures }) => ({
      preset,
      result,
      score: scoreDetection(measures, reference) - (DETECTION_PRESETS[preset].outlinedWalls ? FILLED_HANDICAP : 0) + AGREEMENT * found.filter(other => other.result !== result && sameResult(other.result, result)).length,
    }))
    .sort((a, b) => b.score - a.score)
  const choices: RankedDetection[] = []
  for (const entry of ranked) if (choices.length < MAX_CHOICES && entry.score >= ranked[0].score * MIN_SHARE_OF_BEST && !choices.some(choice => sameResult(choice.result, entry.result))) choices.push(entry)
  return choices
}
