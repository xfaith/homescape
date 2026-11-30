import type { DetectionPreset, PixelDetection } from './floorPlanDetection'

/*
 * Automatic plan type: every type is tried and the most plausible results are offered. No score can know which result is
 * right (a plan with a wall missing looks as tidy as the correct one), so the user always chooses between results that
 * really differ. The number of rooms alone says nothing: noise makes the most rooms.
 */

/** Results offered at most */
export const MAX_CHOICES = 3
/** Regions below this size (m²) are more often furniture or text than rooms */
const TINY_ROOM = 2.5
/** Share of the outline that one region can take beside three or more others: more is usually a page frame around the plan */
const FRAME_SHARE = 0.6

export interface DetectionMeasures {
  rooms: number
  /** Pixels inside the outer walls; leaks to the outside make it small */
  enclosed: number
  /** Share of the enclosed area that is rooms, and walls */
  roomShare: number
  wallShare: number
  /** Share of the wall pixels that belong to the largest connected wall */
  continuity: number
  /** How rectangular the rooms are, weighted by area */
  fill: number
  /** Share of regions that are tiny or were left out */
  noise: number
  /** Share of the enclosed area taken by the largest room */
  largest: number
}

/** Measures of one result; runs where the detection ran, since it looks at every pixel */
export function measureDetection({ rooms, mask, width, height, skippedAt, widthM }: PixelDetection): DetectionMeasures {
  const total = width * height
  const queue = new Int32Array(total)
  const seen = new Uint8Array(total)
  const wall = (i: number) => mask[i * 4 + 3] > 0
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
  const pixelArea = (widthM / width) ** 2
  const enclosed = total - outside
  const roomArea = rooms.reduce((sum, room) => sum + room.area, 0)
  const regions = rooms.length + skippedAt.length
  const share = (area: number) => (enclosed ? area / pixelArea / enclosed : 0)
  return {
    rooms: rooms.length,
    enclosed,
    roomShare: share(roomArea),
    wallShare: enclosed ? walls / enclosed : 0,
    continuity: walls ? connected / walls : 0,
    fill: roomArea ? rooms.reduce((sum, room) => sum + room.area * Math.min(1, room.confidence), 0) / roomArea : 0,
    noise: regions ? (skippedAt.length + rooms.filter(room => room.area < TINY_ROOM).length) / regions : 1,
    largest: share(Math.max(0, ...rooms.slice(0, 1).map(room => room.area))),
  }
}

/** 0 to 1. `reference` is the enclosed area of the most complete plausible result. */
export function scoreDetection(m: DetectionMeasures, reference: number): number {
  if (!m.rooms) return 0
  // Enough rooms for a home is plausible; more rooms are no better
  const plausible = m.rooms === 1 ? 0.45 : m.rooms === 2 ? 0.75 : m.rooms === 3 ? 0.9 : 1
  const complete = reference ? Math.min(1, m.enclosed / reference) : 0
  const thin = m.wallShare <= 0.35 ? 1 : Math.max(0, 1 - (m.wallShare - 0.35) * 3)
  const frame = looksFramed(m) ? 0.6 : 1
  return plausible * frame * (0.3 * complete + 0.2 * Math.min(1, m.roomShare / 0.8) + 0.15 * m.continuity + 0.15 * m.fill + 0.1 * thin + 0.1 * (1 - m.noise))
}

const looksFramed = (m: DetectionMeasures) => m.rooms >= 4 && m.largest > FRAME_SHARE

/**
 * Added for every other plan type that found the same rooms. Tidy results often score alike; types that work differently
 * rarely agree on a mistake. Small, so it only decides between results that are about equally good.
 */
const AGREEMENT = 0.01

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
  const reference = Math.max(0, ...found.filter(entry => !looksFramed(entry.measures)).map(entry => entry.measures.enclosed))
    || Math.max(0, ...found.map(entry => entry.measures.enclosed))
  const ranked = found
    .map(({ preset, result, measures }) => ({
      preset,
      result,
      score: scoreDetection(measures, reference) + AGREEMENT * found.filter(other => other.result !== result && sameResult(other.result, result)).length,
    }))
    .sort((a, b) => b.score - a.score)
  const choices: RankedDetection[] = []
  for (const entry of ranked) if (choices.length < MAX_CHOICES && !choices.some(choice => sameResult(choice.result, entry.result))) choices.push(entry)
  return choices
}
