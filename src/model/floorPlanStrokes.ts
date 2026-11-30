import type { BoundaryEdit, BoundaryTool } from './floorPlanDetection'

/** Numbers of the painted corrections in a detection; 0 means not painted */
export const STROKE_KIND: Record<BoundaryTool, number> = { wall: 1, door: 2, window: 3, erase: 4, virtual: 5, opening: 6, outdoor: 7 }

/**
 * Draws painted corrections, later ones over earlier ones; null when there are none. It goes from the last stroke to the
 * first and skips what is painted already, so many large strokes (a project file can come from anyone) take no longer
 * than painting the plan once. Pure: it runs in the detection worker.
 */
export function paintStrokes(edits: readonly BoundaryEdit[], width: number, height: number, metersPerPixel: number): Uint8Array | null {
  if (!edits.length) return null
  const painted = new Uint8Array(width * height)
  // Per row: the next cell at or after this one that is not painted (one more than the row's width: none)
  const stride = width + 1
  const next = new Int32Array(stride * height)
  for (let i = 0; i < next.length; i++) next[i] = i
  const free = (index: number) => {
    let root = index
    while (next[root] !== root) root = next[root]
    while (next[index] !== root) {
      const after = next[index]
      next[index] = root
      index = after
    }
    return root
  }
  const clamp = (n: number) => Math.max(0, Math.min(1, n))
  for (let e = edits.length - 1; e >= 0; e--) {
    const { from, to, thicknessM } = edits[e]
    if (![from.x, from.y, to.x, to.y, thicknessM].every(Number.isFinite) || thicknessM <= 0) continue
    // Ends may lie outside a cropped image: moving them to its edge would change the stroke's direction
    const ax = from.x * (width - 1), ay = from.y * (height - 1)
    const bx = to.x * (width - 1), by = to.y * (height - 1)
    const dx = bx - ax, dy = by - ay
    const lengthSquared = dx * dx + dy * dy
    const length = Math.sqrt(lengthSquared)
    const radius = Math.max(1, Math.min(Math.max(width, height), thicknessM / metersPerPixel / 2))
    const kind = STROKE_KIND[edits[e].tool]
    const covers = (x: number, y: number) => {
      const along = lengthSquared ? clamp(((x - ax) * dx + (y - ay) * dy) / lengthSquared) : 0
      return Math.hypot(x - ax - along * dx, y - ay - along * dy) <= radius
    }
    const firstRow = Math.max(0, Math.floor(Math.min(ay, by) - radius)), lastRow = Math.min(height - 1, Math.ceil(Math.max(ay, by) + radius))
    for (let y = firstRow; y <= lastRow; y++) {
      // A stroke is convex, so it covers one stretch of every row: both round ends, and the straight part between them
      let low = Infinity, high = -Infinity
      for (const [cx, cy] of [[ax, ay], [bx, by]]) {
        const half = radius * radius - (y - cy) ** 2
        if (half < 0) continue
        low = Math.min(low, cx - Math.sqrt(half))
        high = Math.max(high, cx + Math.sqrt(half))
      }
      if (length > 0) {
        // Between the ends (0 <= along <= length) and within the radius of the line
        let left = -Infinity, right = Infinity
        const within = (slope: number, from0: number, to0: number) => {
          // from0 <= slope * x <= to0
          if (Math.abs(slope) < 1e-12) {
            if (from0 > 0 || to0 < 0) right = -Infinity
            return
          }
          left = Math.max(left, Math.min(from0 / slope, to0 / slope))
          right = Math.min(right, Math.max(from0 / slope, to0 / slope))
        }
        const alongRow = ax * dx - (y - ay) * dy
        within(dx, alongRow, alongRow + lengthSquared)
        const acrossRow = ax * dy + (y - ay) * dx
        within(dy, acrossRow - radius * length, acrossRow + radius * length)
        if (left <= right) {
          low = Math.min(low, left)
          high = Math.max(high, right)
        }
      }
      // The exact test decides at both ends, where the calculated ones can be off by rounding
      let start = Math.max(0, Math.floor(low) - 1), end = Math.min(width - 1, Math.ceil(high) + 1)
      if (!(start <= end)) continue
      const stop = Math.min(end, Math.max(start, Math.ceil(low) + 2))
      while (start <= stop && !covers(start, y)) start++
      if (start > stop) continue
      while (end > start && !covers(end, y)) end--
      const row = y * stride
      for (let at = free(row + start); at <= row + end; at = free(at)) {
        painted[at - y] = kind
        next[at] = at + 1
      }
    }
  }
  return painted
}
