/*
 * Finds stairs: evenly spaced lines of the same length side by side, the treads. Many other things have lines too, so all
 * of this must hold: the lines are thin, as long as a flight is wide, end at the same places, are as far apart as treads,
 * and there is little between them. Floor boards run on past that, tiles also have lines the other way, and hatching and
 * hangers are closer together.
 * Stairs are only suggested: nothing is added unless the user says so. Pure pixel work.
 */

/** Width of a flight and distance between its treads (m) */
const WIDTH = { min: 0.65, max: 1.6 }
const TREAD = { min: 0.2, max: 0.36 }
/** Fewer lines are a step, a shelf or a window */
const MIN_TREADS = 6
/** Thickest line of a tread (m), and how much darker it is than both sides (0 to 255) */
const LINE = 0.04
const DARKER = 12
/** Widest part of a tread that something covers, such as the arrow for up or down (m) */
const COVERED = 0.12
/** How much the ends of two treads next to each other may differ (m), and the distances between treads (share) */
const RAGGED = 0.1
const UNEVEN = 0.14
/** Share of the space between two treads that may be drawn */
const BETWEEN = 0.2
/** Lines along the flight, over this share of it: only the arrow for up or down. More of them are tiles. */
const ALONG = 0.6
const MAX_ALONG = 1

export interface FoundStairs {
  /** The treads: pixels, both ends included */
  box: { x0: number; y0: number; x1: number; y1: number }
  /** The flight runs from left to right in the image, else from top to bottom */
  alongX: boolean
  treads: number
}

interface Tread { line: number; from: number; to: number }

/** `gray` is the brightness of every pixel, dark lines on a light background */
export function findStairs(gray: Float32Array, width: number, height: number, metersPerPixel: number): FoundStairs[] {
  const pixels = (meters: number) => meters / metersPerPixel
  const thickest = Math.max(2, Math.round(pixels(LINE))), covered = Math.max(2, Math.round(pixels(COVERED)))
  const ragged = Math.max(2, pixels(RAGGED))
  const found: FoundStairs[] = []

  for (const alongX of [false, true]) {
    // A tread lies on a line across the flight
    const lines = alongX ? width : height, length = alongX ? height : width
    const at = (line: number, p: number) => (alongX ? p * width + line : line * width + p)
    // Darker than both sides of the line. Not than everything around it: walls at the ends of pale treads would hide them.
    const thin = new Uint8Array(gray.length)
    for (let line = thickest; line < lines - thickest; line++) {
      for (let p = 0; p < length; p++) {
        const value = gray[at(line, p)] + DARKER
        if (gray[at(line - thickest, p)] > value && gray[at(line + thickest, p)] > value) thin[at(line, p)] = 1
      }
    }

    const treads: Tread[] = []
    let open: (Tread & { last: number; first: number })[] = []
    for (let line = 0; line <= lines; line++) {
      const next: typeof open = []
      for (let p = 0; line < lines && p < length; p++) {
        if (!thin[at(line, p)]) continue
        const from = p
        let to = p, drawn = 0
        while (p < length && p - to <= covered) {
          if (thin[at(line, p)]) {
            to = p
            drawn++
          }
          p++
        }
        const size = to - from + 1
        if (size < pixels(WIDTH.min) || size > pixels(WIDTH.max) || drawn < size * 0.8) continue
        const before = open.find(tread => Math.abs(tread.from - from) <= ragged && Math.abs(tread.to - to) <= ragged)
        if (before) {
          open.splice(open.indexOf(before), 1)
          before.last = line
          next.push(before)
        } else next.push({ line, first: line, last: line, from, to })
      }
      for (const tread of open) treads.push({ line: (tread.first + tread.last) / 2, from: tread.from, to: tread.to })
      open = next
    }
    treads.sort((a, b) => a.line - b.line)

    const emptyBetween = (a: Tread, b: Tread) => {
      const start = Math.ceil(a.line + thickest / 2 + 1), end = Math.floor(b.line - thickest / 2 - 1)
      const from = Math.max(a.from, b.from) + covered, to = Math.min(a.to, b.to) - covered
      let drawn = 0, count = 0
      for (let line = start; line <= end; line++) {
        for (let p = from; p <= to; p++) {
          drawn += thin[at(line, p)]
          count++
        }
      }
      return !count || drawn <= count * BETWEEN
    }
    /** Lines that run along the flight, between its sides */
    const linesAlong = (chain: Tread[]) => {
      const first = Math.round(chain[0].line), last = Math.round(chain[chain.length - 1].line)
      const from = Math.max(...chain.map(tread => tread.from)) + covered, to = Math.min(...chain.map(tread => tread.to)) - covered
      let count = 0, before = false
      for (let p = Math.max(thickest, from); p <= Math.min(length - thickest - 1, to); p++) {
        let drawn = 0
        for (let line = first; line <= last; line++) {
          const value = gray[at(line, p)] + DARKER
          if (gray[at(line, p - thickest)] > value && gray[at(line, p + thickest)] > value) drawn++
        }
        const here = drawn >= (last - first + 1) * ALONG
        if (here && !before) count++
        before = here
      }
      return count
    }
    const chains: Tread[][] = []
    treads.forEach((first, i) => {
      for (let j = i + 1; j < treads.length && treads[j].line - first.line <= pixels(TREAD.max); j++) {
        const chain = [first]
        let step = treads[j].line - first.line
        if (step < pixels(TREAD.min)) continue
        for (let k = j; k < treads.length; k++) {
          const last = chain[chain.length - 1], tread = treads[k], gap = tread.line - last.line
          const off = Math.max(1.2, step * UNEVEN)
          if (gap > step + off) break
          if (gap < step - off || Math.abs(tread.from - last.from) > ragged || Math.abs(tread.to - last.to) > ragged || !emptyBetween(last, tread)) continue
          chain.push(tread)
          step = (tread.line - first.line) / (chain.length - 1)
        }
        if (chain.length >= MIN_TREADS && linesAlong(chain) <= MAX_ALONG) chains.push(chain)
      }
    })
    const used = new Set<Tread>()
    for (const chain of chains.sort((a, b) => b.length - a.length)) {
      if (chain.some(tread => used.has(tread))) continue
      for (const tread of chain) used.add(tread)
      const from = Math.round(Math.min(...chain.map(tread => tread.from))), to = Math.round(Math.max(...chain.map(tread => tread.to)))
      const first = Math.round(chain[0].line), last = Math.round(chain[chain.length - 1].line)
      found.push({
        box: alongX ? { x0: first, y0: from, x1: last, y1: to } : { x0: from, y0: first, x1: to, y1: last },
        alongX, treads: chain.length,
      })
    }
  }
  return found
}
