import type { DetectedPixels } from './floorPlanCleanup'
import type { DetectionInput } from './floorPlanDetection'
import { brightness, darkWalls } from './floorPlanPolarity'

/*
 * Doors by their symbol: the open leaf and the quarter circle it swings along. The width of a gap alone does not tell a
 * door from an open passage, so the scanner only closes narrow gaps between long walls. A symbol that fits a gap is strong
 * evidence: such a gap is closed although it is wider, or although the wall next to it is only a short piece beside a
 * corner. Such a piece is joined to the wall network, also next to a door the scanner found. Nothing is closed without a symbol, so furniture near a wall cannot split a room.
 *
 * The symbol also shows where the hinge is and to which side the door opens. That is read from the image when rooms are
 * generated (`doorSymbolReader`), so it needs nothing from the detection and works for painted doors too. Pure pixel work.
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

/** How far the hinge may be from the end of a found door (m): its ends are thickened or painted by hand */
const HINGE_REACH = 0.1
/** A leaf that is drawn half open: its angle to the wall in degrees, and the shares of it and of its short arc that are drawn */
const AJAR = { from: 30, to: 60, step: 3, leaf: 0.9, arc: 0.85 }
/** A direction counts when it matches better than any other by this much (a full match is 2) */
const CLEAR = 0.2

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

interface Swing {
  across: boolean
  /** Lines of pixels over the depth of the wall */
  first: number
  last: number
  /** Place of the hinge along the wall, and where the gap is from there */
  hinge: number
  direction: 1 | -1
  /** Where the door opens to: a higher (1) or lower (-1) line */
  side: 1 | -1
  /** About the length of the leaf, and how much the radius may differ (pixels) */
  size: number
  tolerance: number
}

/**
 * Matches the symbol of a door: 0 for none, else the drawn shares of the arc and the leaf together (at most 2).
 * `thick` is how far the leaf may be from the hinge; `any` stops at the first match.
 */
function symbolMatcher(ink: Uint8Array, width: number, height: number, thick: number, slack: number) {
  const angles: [cos: number, sin: number][] = []
  for (let degrees = FROM; degrees <= TO; degrees += STEP) angles.push([Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)])

  return ({ across, first, last, hinge, direction, side, size, tolerance }: Swing, any: boolean): number => {
    const inkAt = (along: number, line: number) => {
      const p = Math.round(along), q = Math.round(line)
      const x = across ? q : p, y = across ? p : q
      return x >= 0 && y >= 0 && x < width && y < height && ink[y * width + x] === 1
    }
    /** Share of a quarter circle around the hinge that is drawn, also on the pixels next to it */
    const arc = (line: number, reach: number) => {
      let hits = 0
      for (const [cos, sin] of angles) {
        const hit = (r: number) => inkAt(hinge + direction * cos * r, line + side * sin * r)
        if (hit(reach) || hit(reach - 1) || hit(reach + 1)) hits++
      }
      return hits / angles.length
    }
    const leaf = (line: number, reach: number) => {
      let best = 0
      const start = Math.ceil(reach * 0.3), end = Math.floor(reach * 0.9)
      for (let offset = -thick; offset <= thick; offset++) {
        let hits = 0
        for (let r = start; r <= end; r++) if (inkAt(hinge + offset, line + side * r)) hits++
        best = Math.max(best, hits / (end - start + 1))
      }
      return best
    }
    const face = side < 0 ? first : last, back = side < 0 ? last : first
    const gapTo = Math.max(3, Math.round(size * 0.1))
    let best = 0
    // The hinge is drawn anywhere between the two faces of the wall
    for (let line = face + side * slack; side * (line - back) >= 0; line -= side) {
      for (let reach = size - tolerance; reach <= size + tolerance; reach++) {
        const drawn = arc(line, reach)
        if (drawn < ARC) continue
        if (drawn - Math.max(arc(line, reach - gapTo), arc(line, reach + gapTo)) < CONTRAST) continue
        const open = leaf(line, reach)
        if (open < LEAF) continue
        best = Math.max(best, drawn + open)
        if (any) return best
      }
    }
    return best
  }
}

/**
 * Matches a door that is drawn half open: a straight leaf at an angle, and the short arc from its tip to the other end of
 * the gap. In small images the leaf looks like a quarter circle around that other end, and the short arc like its leaf,
 * so this symbol comes first. A door that is drawn fully open has nothing where the short arc would be.
 */
function ajarMatcher(ink: Uint8Array, width: number, height: number, slack: number) {
  return ({ across, first, last, hinge, direction, side, size, tolerance }: Swing): number => {
    const inkAt = (along: number, line: number) => {
      const p = Math.round(along), q = Math.round(line)
      const x = across ? q : p, y = across ? p : q
      return x >= 0 && y >= 0 && x < width && y < height && ink[y * width + x] === 1
    }
    const apart = Math.max(3, Math.round(size * 0.15))
    const face = side < 0 ? first : last, back = side < 0 ? last : first
    let best = 0
    for (let line = face + side * slack; side * (line - back) >= 0; line -= side) {
      for (let degrees = AJAR.from; degrees <= AJAR.to; degrees += AJAR.step) {
        const angle = (degrees * Math.PI) / 180, cos = Math.cos(angle), sin = Math.sin(angle)
        /** Share of a line beside the leaf that is drawn */
        const drawn = (offset: number) => {
          const start = Math.ceil(size * 0.25), end = Math.floor(size * 0.85)
          let hits = 0
          for (let r = start; r <= end; r++) if (inkAt(hinge + direction * (cos * r - sin * offset), line + side * (sin * r + cos * offset))) hits++
          return hits / (end - start + 1)
        }
        const leaf = drawn(0)
        if (leaf < AJAR.leaf || leaf - Math.max(drawn(-apart), drawn(apart)) < CONTRAST) continue
        for (let reach = size - tolerance; reach <= size + tolerance; reach++) {
          let hits = 0, count = 0
          // The ends of the arc touch the wall and the leaf
          for (let at = 8; at <= degrees - 8; at += STEP) {
            const x = Math.cos((at * Math.PI) / 180), y = Math.sin((at * Math.PI) / 180)
            count++
            if ([reach, reach - 1, reach + 1].some(r => inkAt(hinge + direction * x * r, line + side * y * r))) hits++
          }
          if (hits / count >= AJAR.arc) best = Math.max(best, leaf + hits / count)
        }
      }
    }
    return best
  }
}

const inkRadius = (metersPerPixel: number) => Math.max(4, Math.round(SURROUNDINGS / metersPerPixel))
const slackOf = (metersPerPixel: number) => Math.max(1, Math.round(0.02 / metersPerPixel))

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
  const ink = findInk(gray, width, height, inkRadius(metersPerPixel))
  const slack = slackOf(metersPerPixel)
  const match = symbolMatcher(ink, width, height, slack + radius, slack)

  for (const { lines, across } of gaps) {
    const from = middle(lines.map(line => line[1])), to = middle(lines.map(line => line[2]))
    const first = lines[0][0], last = lines[lines.length - 1][0]
    /** Whether a leaf with about this length hangs at one end of the gap and opens to one side */
    const swings = (hinge: number, direction: 1 | -1, side: 1 | -1, size: number) =>
      match({ across, first, last, hinge, direction, side, size, tolerance: Math.max(2, Math.round(size * RADIUS)) }, true) > 0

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

/** A found or painted door: the pixels it covers, both ends included */
export interface DoorBox { x0: number; y0: number; x1: number; y1: number }

export interface DoorSymbol {
  /** Which end of the door has the hinge, in image coordinates; null for two leaves, which have one at each end */
  hinge: 'low' | 'high' | null
  /** Whether it opens toward higher (1) or lower (-1) image coordinates, across the wall */
  side: 1 | -1
}

export interface DoorSymbolReader {
  width: number
  height: number
  /** The symbol drawn at a door; null when there is none, or when it could be read in more than one way */
  read: (box: DoorBox) => DoorSymbol | null
}

/** Reads door symbols from the image that the doors were found in. The image is only prepared when a door is read. */
export function doorSymbolReader({ pixels, width, height, widthM }: DetectionInput, wallColor?: 'dark' | 'light'): DoorSymbolReader {
  const metersPerPixel = widthM / width
  const slack = slackOf(metersPerPixel)
  let matchers: { open: ReturnType<typeof symbolMatcher>; ajar: ReturnType<typeof ajarMatcher> } | undefined
  const prepare = () => {
    const walls = darkWalls(pixels, wallColor)
    const gray = new Float32Array(width * height)
    for (let i = 0; i < gray.length; i++) gray[i] = brightness(walls, i * 4)
    const ink = findInk(gray, width, height, inkRadius(metersPerPixel))
    return { open: symbolMatcher(ink, width, height, 2 * slack, slack), ajar: ajarMatcher(ink, width, height, slack) }
  }
  return {
    width, height,
    read: ({ x0, y0, x1, y1 }) => {
      const across = y1 - y0 > x1 - x0
      const [from, to, first, last] = across ? [y0, y1, x0, x1] : [x0, x1, y0, y1]
      const length = to - from + 1, lengthM = length * metersPerPixel
      if (lengthM < SINGLE.min || lengthM > DOUBLE.max || last - first > Math.ceil((2 * DEPTH.max) / metersPerPixel)) return null
      const { open, ajar } = (matchers ??= prepare())
      const reach = Math.max(1, Math.round(HINGE_REACH / metersPerPixel))
      const score = (matches: (swing: Swing, any: boolean) => number, end: 'low' | 'high', side: 1 | -1, size: number) => {
        let best = 0
        for (let offset = -reach; offset <= reach; offset++) {
          best = Math.max(best, matches({
            across, first, last, side, size, hinge: (end === 'low' ? from : to) + offset, direction: end === 'low' ? 1 : -1,
            // The length is off by up to twice the reach as well
            tolerance: Math.max(2, Math.round(size * RADIUS), reach),
          }, false))
        }
        return best
      }
      if (lengthM <= SINGLE.max) {
        for (const matches of [ajar, open]) {
          const options = ([['low', 1], ['low', -1], ['high', 1], ['high', -1]] as const)
            .map(([hinge, side]) => ({ hinge, side, score: score(matches, hinge, side, length) }))
            .sort((a, b) => b.score - a.score)
          if (options[0].score > 0) return options[0].score - options[1].score >= CLEAR ? { hinge: options[0].hinge, side: options[0].side } : null
        }
      }
      if (lengthM < DOUBLE.min) return null
      const half = Math.round(length / 2)
      const [plus, minus] = ([1, -1] as const).map(side => Math.min(score(open, 'low', side, half), score(open, 'high', side, half)))
      return Math.abs(plus - minus) >= CLEAR ? { hinge: null, side: plus > minus ? 1 : -1 } : null
    },
  }
}
