import type { DetectedPixels } from './floorPlanCleanup'

/*
 * Doors by their symbol: the open leaf and the quarter circle it swings along. The width of a gap alone does not tell a
 * door from an open passage, so the scanner only closes narrow gaps between long walls. A symbol that fits a gap is strong
 * evidence: such a gap is closed although it is wider, or although the wall next to it is only a short piece beside a
 * corner. Such a piece is joined to the wall network, also next to a door the scanner found. Nothing is closed without a symbol, so furniture near a wall cannot split a room. Pure pixel work for the worker.
 */

/** Width of a gap (m), for one leaf and for two leaves that meet in the middle */
const SINGLE = { min: 0.5, max: 1.5 }
const DOUBLE = { min: 1.1, max: 2.6 }
/** Depth of a wall with a door (m) */
const DEPTH = { min: 0.04, max: 0.45 }
/** Ends of the same gap may differ this much between two lines of pixels (m) */
const RAGGED = 0.05
/** Longest piece of wall that is joined to the wall network next to a door (m) */
const MAX_PIECE = 0.7
/** Both ends of a gap must lead to a wall on this share of its lines: furniture and text have round shapes too */
const IN_WALL = 0.5

/** A pixel is ink when it is this much darker than its surroundings */
const INK = 14
const SURROUNDINGS = 0.25
/** Share of the arc and of the leaf that must be drawn */
const ARC = 0.72
const LEAF = 0.6
/** The same arc a bit smaller or larger must be emptier by this share: a wooden floor or hatching has ink everywhere */
const CONTRAST = 0.4
/** The radius differs from the width of the gap by at most this share */
const RADIUS = 0.14
/** Part of the quarter circle that is looked at, in degrees: its ends touch the leaf and the wall */
const FROM = 14
const TO = 76
const STEP = 2.5

export interface DoorImage {
  /** Brightness of every pixel, dark walls on a light background (0 to 255) */
  gray: Float32Array
  /** Pixels as dark as a wall, and as thick as one in both directions */
  body: Uint8Array
}

interface Gap { lines: [line: number, from: number, to: number][]; across: boolean }

/** Pixels that are darker than what is around them: also thin gray lines, whatever the thresholds of the plan type are */
function findInk(gray: Float32Array, width: number, height: number, radius: number): Uint8Array {
  const sums = new Float64Array((width + 1) * (height + 1))
  for (let y = 0; y < height; y++) {
    let row = 0
    for (let x = 0; x < width; x++) {
      row += gray[y * width + x]
      sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1] + row
    }
  }
  const ink = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius), y1 = Math.min(height, y + radius + 1)
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - radius), x1 = Math.min(width, x + radius + 1)
      const sum = sums[y1 * (width + 1) + x1] - sums[y0 * (width + 1) + x1] - sums[y1 * (width + 1) + x0] + sums[y0 * (width + 1) + x0]
      if (gray[y * width + x] < sum / ((x1 - x0) * (y1 - y0)) - INK) ink[y * width + x] = 1
    }
  }
  return ink
}

/**
 * Straight gaps between two solid ends, over the depth of a wall. Doors the scanner found count as gaps too. Nothing is
 * thickened here (unlike `barrier`), so the gaps have their real width.
 */
function findGaps({ width, height, metersPerPixel, structural, windows, repairs, manual }: DetectedPixels, body: Uint8Array): Gap[] {
  const min = Math.max(3, Math.round(SINGLE.min / metersPerPixel)), max = Math.round(DOUBLE.max / metersPerPixel)
  const ragged = Math.max(2, Math.round(RAGGED / metersPerPixel))
  const least = Math.max(2, Math.round(DEPTH.min / metersPerPixel)), most = Math.ceil(DEPTH.max / metersPerPixel)
  const gaps: Gap[] = []
  for (const across of [false, true]) {
    const lineCount = across ? width : height, length = across ? height : width
    const at = (line: number, p: number) => (across ? p * width + line : line * width + p)
    let open: Gap[] = []
    const finish = (gap: Gap) => { if (gap.lines.length >= least && gap.lines.length <= most) gaps.push(gap) }
    for (let line = 0; line < lineCount; line++) {
      const next: Gap[] = []
      let solidEnd = -1
      for (let p = 0; p < length; p++) {
        const index = at(line, p)
        if (!body[index] && !structural[index] && !windows[index] && !repairs[index]) continue
        const size = p - solidEnd - 1
        if (solidEnd >= 0 && size >= min && size <= max) {
          const from = solidEnd + 1, to = p - 1
          let free = true
          // An erased place stays open
          for (let q = from; q <= to && free && manual; q++) free = !manual[at(line, q)]
          if (free) {
            const before = open.findIndex(gap => {
              const [, lastFrom, lastTo] = gap.lines[gap.lines.length - 1]
              return Math.abs(lastFrom - from) <= ragged && Math.abs(lastTo - to) <= ragged
            })
            if (before >= 0) {
              const [gap] = open.splice(before, 1)
              gap.lines.push([line, from, to])
              next.push(gap)
            } else next.push({ lines: [[line, from, to]], across })
          }
        }
        solidEnd = p
      }
      open.forEach(finish)
      open = next
    }
    open.forEach(finish)
  }
  return gaps
}

const middle = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]

/**
 * Closes gaps that have a door symbol, and joins the pieces of wall at their ends to the wall network. Returns the cells
 * of these doors.
 */
export function closeDoors(pixels: DetectedPixels, { gray, body }: DoorImage): Uint8Array {
  const { width, height, metersPerPixel, barrier, structural, doorways, radius } = pixels
  const proven = new Uint8Array(width * height)
  const gaps = findGaps(pixels, body)
  if (!gaps.length) return proven
  const ink = findInk(gray, width, height, Math.max(4, Math.round(SURROUNDINGS / metersPerPixel)))
  const slack = Math.max(1, Math.round(0.02 / metersPerPixel))
  const angles: [cos: number, sin: number][] = []
  for (let degrees = FROM; degrees <= TO; degrees += STEP) angles.push([Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)])

  for (const { lines, across } of gaps) {
    const from = middle(lines.map(line => line[1])), to = middle(lines.map(line => line[2]))
    const first = lines[0][0], last = lines[lines.length - 1][0]
    const inkAt = (along: number, line: number) => {
      const p = Math.round(along), q = Math.round(line)
      const x = across ? q : p, y = across ? p : q
      return x >= 0 && y >= 0 && x < width && y < height && ink[y * width + x] === 1
    }
    /** Whether a leaf with about this length hangs at one end of the gap and opens to one side */
    const swings = (hinge: number, direction: 1 | -1, side: 1 | -1, size: number) => {
      /** Share of a quarter circle around the hinge that is drawn; `near` also accepts the pixels next to it */
      const arc = (line: number, reach: number, near: boolean) => {
        let hits = 0
        for (const [cos, sin] of angles) {
          const hit = (r: number) => inkAt(hinge + direction * cos * r, line + side * sin * r)
          if (hit(reach) || (near && (hit(reach - 1) || hit(reach + 1)))) hits++
        }
        return hits / angles.length
      }
      const leaf = (line: number, reach: number) => {
        let best = 0
        const start = Math.ceil(reach * 0.3), end = Math.floor(reach * 0.9)
        for (let offset = -slack - radius; offset <= slack + radius; offset++) {
          let hits = 0
          for (let r = start; r <= end; r++) if (inkAt(hinge + offset, line + side * r)) hits++
          best = Math.max(best, hits / (end - start + 1))
        }
        return best
      }
      const face = side < 0 ? first : last, back = side < 0 ? last : first
      const tolerance = Math.max(2, Math.round(size * RADIUS))
      const gapTo = Math.max(3, Math.round(size * 0.1))
      // The hinge is drawn anywhere between the two faces of the wall
      for (let line = face + side * slack; side * (line - back) >= 0; line -= side) {
        for (let reach = size - tolerance; reach <= size + tolerance; reach++) {
          const drawn = arc(line, reach, true)
          if (drawn < ARC) continue
          if (drawn - Math.max(arc(line, reach - gapTo, true), arc(line, reach + gapTo, true)) < CONTRAST) continue
          if (leaf(line, reach) >= LEAF) return true
        }
      }
      return false
    }

    const longest = Math.round(MAX_PIECE / metersPerPixel)
    const at = (line: number, p: number) => (across ? p * width + line : line * width + p)
    const inside = (p: number) => p >= 0 && p < (across ? height : width)
    /** Whether a wall begins here, or after a piece that is too short to be found as one */
    const leadsToWall = (line: number, edge: number, step: 1 | -1) => {
      let p = edge
      for (let count = 0; inside(p) && body[at(line, p)] && !structural[at(line, p)] && count < longest; count++) p += step
      return inside(p) && structural[at(line, p)] === 1
    }
    const share = (end: 1 | 2, step: 1 | -1) => lines.filter(entry => leadsToWall(entry[0], entry[end] + step, step)).length / lines.length
    if (share(1, -1) < IN_WALL || share(2, 1) < IN_WALL) continue

    const size = to - from + 1, sizeM = size * metersPerPixel
    const sides = [1, -1] as const
    const single = sizeM >= SINGLE.min && sizeM <= SINGLE.max && sides.some(side => swings(from, 1, side, size) || swings(to, -1, side, size))
    const half = Math.round(size / 2)
    const double = !single && sizeM >= DOUBLE.min && sizeM <= DOUBLE.max && sides.some(side => swings(from, 1, side, half) && swings(to, -1, side, half))
    if (!single && !double) continue

    for (const [line, start, end] of lines) {
      for (let p = start; p <= end; p++) barrier[at(line, p)] = doorways[at(line, p)] = proven[at(line, p)] = 1
      for (const [edge, step] of [[start - 1, -1], [end + 1, 1]] as const) {
        // Not only where `barrier` is still open: a door the scanner found is thickened into the piece next to it
        for (let p = edge, count = 0; inside(p) && body[at(line, p)] && !structural[at(line, p)] && count < longest; p += step, count++) barrier[at(line, p)] = structural[at(line, p)] = 1
      }
    }
  }
  return proven
}
